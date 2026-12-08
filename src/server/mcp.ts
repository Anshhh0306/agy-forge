import fs from 'node:fs';
import path from 'node:path';
import { convertMcpConfigObject } from './converter.js';
import { checkMcpServerHealth } from './health.js';
import {
  loadForgeState,
  parseJsoncString,
  readJsonc,
  saveForgeState,
  writeJsonAtomic,
} from './fs-utils.js';
import {
  assertInsideRoot,
  assertValidSlug,
  findNativeManifestPath,
  getBuiltinPluginsRoot,
  isBuiltinPath,
  resolveScopeRoot,
} from './paths.js';
import type {
  ConvertAction,
  ConvertReport,
  McpServerConfig,
  McpServerEntry,
  McpTransport,
  ScopeKind,
} from './types.js';

interface McpFileContent {
  mcpServers?: Record<string, McpServerConfig>;
}

function classifyMcpConfig(raw: McpServerConfig): {
  transport: McpTransport;
  normalized: McpServerConfig;
  legacySseWarning: boolean;
} {
  const copy: McpServerConfig = { ...raw };

  const urlKey: 'url' | 'serverUrl' | null =
    typeof copy.url === 'string' && copy.url.trim()
      ? 'url'
      : typeof copy.serverUrl === 'string' && copy.serverUrl.trim()
        ? 'serverUrl'
        : null;

  if (urlKey) {
    const cleanUrl = String(copy[urlKey]).trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      throw new Error(`Invalid MCP server URL: "${cleanUrl}".`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`MCP server URL must use http:// or https:// (got "${cleanUrl}").`);
    }
    copy[urlKey] = cleanUrl;
    const legacySseWarning = /\/sse(\?|$|#)/i.test(cleanUrl);
    return { transport: 'http', normalized: copy, legacySseWarning };
  }

  if (typeof copy.command === 'string' && copy.command.trim()) {
    copy.command = copy.command.trim();
    if (copy.args !== undefined) {
      if (!Array.isArray(copy.args) || copy.args.some((a) => typeof a !== 'string')) {
        throw new Error('MCP server "args" must be an array of strings.');
      }
    }
    if (copy.env !== undefined) {
      if (typeof copy.env !== 'object' || copy.env === null || Array.isArray(copy.env)) {
        throw new Error('MCP server "env" must be an object of string values.');
      }
      const cleanEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(copy.env)) {
        cleanEnv[k] = String(v);
      }
      copy.env = cleanEnv;
    }
    return { transport: 'stdio', normalized: copy, legacySseWarning: false };
  }

  throw new Error('MCP server must define either a "command" (Stdio) or a "url" (Streamable HTTP).');
}

function assertValidServerName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('MCP server name is required.');
  }
  if (/[\r\n/\\]/.test(trimmed)) {
    throw new Error('MCP server name cannot contain slashes or newlines.');
  }
  return trimmed;
}

export function resolveMcpTargetFile(
  scope: ScopeKind,
  workspacePath: string | undefined,
  target: 'scope' | 'plugin',
  pluginDir: string | undefined,
  createScopeDir: boolean
): string {
  const { scopeRoot } = resolveScopeRoot(scope, workspacePath, createScopeDir);

  if (target === 'scope') {
    return assertInsideRoot(path.join(scopeRoot, 'mcp_config.json'), scopeRoot);
  }

  if (!pluginDir) {
    throw new Error('Plugin directory is required when target is "plugin".');
  }
  const cleanDir = assertValidSlug(pluginDir, 'Plugin directory');
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginPath = assertInsideRoot(path.join(pluginsRoot, cleanDir), pluginsRoot);
  if (isBuiltinPath(pluginPath)) {
    throw new Error('Cannot modify MCP servers of a built-in plugin.');
  }
  if (!findNativeManifestPath(pluginPath)) {
    throw new Error(`Plugin "${cleanDir}" does not exist in the selected scope.`);
  }
  return assertInsideRoot(path.join(pluginPath, 'mcp_config.json'), pluginPath);
}

function readMcpMap(filePath: string): Record<string, McpServerConfig> {
  const data = readJsonc<McpFileContent>(filePath, {});
  if (data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers)) {
    return { ...data.mcpServers };
  }
  return {};
}

function writeMcpMap(filePath: string, servers: Record<string, McpServerConfig>): void {
  writeJsonAtomic(filePath, { mcpServers: servers });
}

export function listMcpServers(
  scopeRoot: string,
  dataDir: string,
  includeBuiltin: boolean
): McpServerEntry[] {
  const results: McpServerEntry[] = [];
  const state = loadForgeState(dataDir);
  const pathCache = new Map<string, boolean>();

  const collectFromFile = (
    targetFile: string,
    target: 'scope' | 'plugin',
    pluginDir: string | undefined,
    isBuiltin: boolean
  ) => {
    const activeMap = readMcpMap(targetFile);
    const pluginRootPath = target === 'plugin' ? path.dirname(targetFile) : undefined;
    for (const [name, cfg] of Object.entries(activeMap)) {
      if (!cfg || typeof cfg !== 'object') continue;
      let transport: McpTransport = typeof cfg.url === 'string' || typeof cfg.serverUrl === 'string' ? 'http' : 'stdio';
      let normalized = cfg;
      let legacySseWarning = false;
      try {
        const res = classifyMcpConfig(cfg);
        transport = res.transport;
        normalized = res.normalized;
        legacySseWarning = res.legacySseWarning;
      } catch {
        // Keep malformed entries visible so user can fix or delete them
      }
      const health = !isBuiltin
        ? checkMcpServerHealth(name, normalized, pluginRootPath, pathCache)
        : undefined;
      results.push({
        name,
        target,
        pluginDir,
        targetFile,
        transport,
        enabled: true,
        isBuiltin,
        legacySseWarning,
        config: normalized,
        ...(health ? { health } : {}),
      });
    }

    if (!isBuiltin) {
      const disabledMap = state.disabledMcp[path.resolve(targetFile)] || {};
      for (const [name, cfg] of Object.entries(disabledMap)) {
        if (name in activeMap) continue;
        const transport: McpTransport =
          typeof cfg.url === 'string' || typeof cfg.serverUrl === 'string' ? 'http' : 'stdio';
        const urlStr = typeof cfg.url === 'string' ? cfg.url : typeof cfg.serverUrl === 'string' ? cfg.serverUrl : '';
        results.push({
          name,
          target,
          pluginDir,
          targetFile,
          transport,
          enabled: false,
          isBuiltin: false,
          legacySseWarning: /\/sse(\?|$|#)/i.test(urlStr),
          config: cfg,
        });
      }
    }
  };

  // Scope mcp_config.json
  const scopeMcpFile = path.join(scopeRoot, 'mcp_config.json');
  collectFromFile(scopeMcpFile, 'scope', undefined, false);

  // User plugins
  const userPluginsDir = path.join(scopeRoot, 'plugins');
  if (fs.existsSync(userPluginsDir) && fs.statSync(userPluginsDir).isDirectory()) {
    for (const entry of fs.readdirSync(userPluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pluginMcpFile = path.join(userPluginsDir, entry.name, 'mcp_config.json');
      if (fs.existsSync(pluginMcpFile) || state.disabledMcp[path.resolve(pluginMcpFile)]) {
        collectFromFile(pluginMcpFile, 'plugin', entry.name, false);
      }
    }
  }

  // Built-in plugins (read-only)
  if (includeBuiltin) {
    const builtinRoot = getBuiltinPluginsRoot();
    if (fs.existsSync(builtinRoot) && fs.statSync(builtinRoot).isDirectory()) {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pluginMcpFile = path.join(builtinRoot, entry.name, 'mcp_config.json');
        if (fs.existsSync(pluginMcpFile)) {
          collectFromFile(pluginMcpFile, 'plugin', entry.name, true);
        }
      }
    }
  }

  return results;
}

export function saveMcpServer(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  originalName?: string;
  config: McpServerConfig;
  dataDir: string;
}): { name: string; targetFile: string; legacySseWarning: boolean } {
  const name = assertValidServerName(params.name);
  const { normalized, legacySseWarning } = classifyMcpConfig(params.config);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );

  const activeMap = readMcpMap(targetFile);
  if (params.originalName && params.originalName !== name) {
    delete activeMap[params.originalName];
  }

  const state = loadForgeState(params.dataDir);
  const key = path.resolve(targetFile);
  if (state.disabledMcp[key]) {
    if (params.originalName && params.originalName !== name) {
      delete state.disabledMcp[key][params.originalName];
    }
    delete state.disabledMcp[key][name];
    if (Object.keys(state.disabledMcp[key]).length === 0) {
      delete state.disabledMcp[key];
    }
    saveForgeState(params.dataDir, state);
  }

  activeMap[name] = normalized;
  writeMcpMap(targetFile, activeMap);

  return { name, targetFile, legacySseWarning };
}

export function importMcpJson(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  rawJson: string;
  fallbackName?: string;
  overwrite?: boolean;
  convertForAntigravity?: boolean;
}): {
  added: string[];
  updated: string[];
  skipped: string[];
  converted: string[];
  warnings: string[];
  targetFile: string;
} {
  let parsed: unknown;
  try {
    parsed = parseJsoncString<unknown>(params.rawJson);
  } catch (err) {
    throw new Error(`Invalid JSON/JSONC input: ${(err as Error).message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JSON snippet must be an object containing "mcpServers" or server entries.');
  }

  const obj = parsed as Record<string, unknown>;
  let candidates: Record<string, unknown> = {};

  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    candidates = obj.mcpServers as Record<string, unknown>;
  } else if (
    typeof obj.command === 'string' ||
    typeof obj.url === 'string' ||
    typeof obj.serverUrl === 'string' ||
    typeof obj.httpUrl === 'string'
  ) {
    const name = assertValidServerName(params.fallbackName || 'imported-server');
    candidates = { [name]: obj };
  } else {
    candidates = obj;
  }

  const entries = Object.entries(candidates);
  if (entries.length === 0) {
    throw new Error('No MCP server entries found in JSON snippet.');
  }

  const shouldConvert = params.convertForAntigravity !== false;
  const converted: string[] = [];
  const validated: Array<{ name: string; config: McpServerConfig; legacySseWarning: boolean }> = [];
  for (const [rawName, rawCfg] of entries) {
    if (!rawCfg || typeof rawCfg !== 'object' || Array.isArray(rawCfg)) {
      throw new Error(`Invalid configuration for MCP server "${rawName}".`);
    }
    const cleanName = assertValidServerName(rawName);
    let candidateCfg = rawCfg as McpServerConfig;
    if (shouldConvert) {
      const res = convertMcpConfigObject(candidateCfg);
      candidateCfg = res.config;
      if (res.changes.length > 0) {
        converted.push(`${cleanName} (${res.changes.join(', ')})`);
      }
    }
    const { normalized, legacySseWarning } = classifyMcpConfig(candidateCfg);
    validated.push({ name: cleanName, config: normalized, legacySseWarning });
  }

  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );
  const existing = readMcpMap(targetFile);

  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

  for (const item of validated) {
    if (item.legacySseWarning) {
      warnings.push(
        `Server "${item.name}" points to an /sse endpoint. Antigravity uses Streamable HTTP (/mcp); legacy SSE servers may need a stdio bridge such as mcp-remote.`
      );
    }
    if (item.name in existing) {
      if (params.overwrite) {
        existing[item.name] = item.config;
        updated.push(item.name);
      } else {
        skipped.push(item.name);
      }
    } else {
      existing[item.name] = item.config;
      added.push(item.name);
    }
  }

  writeMcpMap(targetFile, existing);
  return { added, updated, skipped, converted, warnings, targetFile };
}

export function convertMcpServer(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  dryRun?: boolean;
  dataDir: string;
}): ConvertReport {
  const name = assertValidServerName(params.name);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const key = path.resolve(targetFile);
  const activeMap = readMcpMap(targetFile);
  const state = loadForgeState(params.dataDir);
  const disabledMap = state.disabledMcp[key] || {};

  const inActive = name in activeMap;
  const inDisabled = !inActive && name in disabledMap;
  if (!inActive && !inDisabled) {
    throw new Error(`MCP server "${name}" not found.`);
  }

  const rawCfg = inActive ? activeMap[name] : disabledMap[name];
  const { config, changes } = convertMcpConfigObject(rawCfg);
  const { normalized } = classifyMcpConfig(config);
  const dryRun = Boolean(params.dryRun);

  const actions: ConvertAction[] = [];
  if (changes.length > 0 || JSON.stringify(normalized) !== JSON.stringify(rawCfg)) {
    if (!dryRun) {
      if (inActive) {
        activeMap[name] = normalized;
        writeMcpMap(targetFile, activeMap);
      } else {
        disabledMap[name] = normalized;
        state.disabledMcp[key] = disabledMap;
        saveForgeState(params.dataDir, state);
      }
    }
    actions.push({
      category: 'mcp',
      action: 'update',
      target: `${name} (${path.basename(targetFile)})`,
      detail: changes.join('; ') || 'Normalized MCP server config for Antigravity',
    });
  }

  return {
    detectedFormats: [
      typeof rawCfg.url === 'string' || typeof rawCfg.serverUrl === 'string' ? 'HTTP/SSE' : 'Stdio',
    ],
    dryRun,
    actions,
    summary:
      actions.length === 0
        ? `MCP server "${name}" is already Antigravity-compatible.`
        : dryRun
          ? `Ready to convert MCP server "${name}".`
          : `Converted MCP server "${name}": ${actions[0].detail}`,
  };
}

export function toggleMcpServer(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  enabled: boolean;
  dataDir: string;
}): { name: string; enabled: boolean } {
  const name = assertValidServerName(params.name);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const key = path.resolve(targetFile);
  const activeMap = readMcpMap(targetFile);
  const state = loadForgeState(params.dataDir);
  const disabledMap = state.disabledMcp[key] || {};

  if (params.enabled) {
    const stashed = disabledMap[name];
    if (!stashed && !(name in activeMap)) {
      throw new Error(`Disabled MCP server "${name}" not found in stash.`);
    }
    if (stashed) {
      activeMap[name] = stashed;
      delete disabledMap[name];
      if (Object.keys(disabledMap).length === 0) {
        delete state.disabledMcp[key];
      } else {
        state.disabledMcp[key] = disabledMap;
      }
      writeMcpMap(targetFile, activeMap);
      saveForgeState(params.dataDir, state);
    }
  } else {
    const activeCfg = activeMap[name];
    if (!activeCfg && !(name in disabledMap)) {
      throw new Error(`Active MCP server "${name}" not found.`);
    }
    if (activeCfg) {
      disabledMap[name] = activeCfg;
      state.disabledMcp[key] = disabledMap;
      delete activeMap[name];
      writeMcpMap(targetFile, activeMap);
      saveForgeState(params.dataDir, state);
    }
  }

  return { name, enabled: params.enabled };
}

export function deleteMcpServer(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  dataDir: string;
}): { name: string } {
  const name = assertValidServerName(params.name);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const key = path.resolve(targetFile);
  const activeMap = readMcpMap(targetFile);
  const state = loadForgeState(params.dataDir);

  let removed = false;
  if (name in activeMap) {
    delete activeMap[name];
    writeMcpMap(targetFile, activeMap);
    removed = true;
  }

  if (state.disabledMcp[key] && name in state.disabledMcp[key]) {
    delete state.disabledMcp[key][name];
    if (Object.keys(state.disabledMcp[key]).length === 0) {
      delete state.disabledMcp[key];
    }
    saveForgeState(params.dataDir, state);
    removed = true;
  }

  if (!removed) {
    throw new Error(`MCP server "${name}" not found.`);
  }

  return { name };
}
