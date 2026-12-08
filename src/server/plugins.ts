import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertPluginForAntigravity,
  detectPluginFormats,
  readConvertLedger,
  recordPrebuiltMcpInLedger,
  recordPreservedExcludedPathsInLedger,
  removeLedgerCreatedFiles,
  sanitizeManifest,
  sha256File,
  syncMcpLedgerHash,
} from './converter.js';
import {
  checkPluginRuntimeHealth,
  detectRebuildRecommendedAfterUpdate,
  detectServerJsonPrebuilt,
} from './health.js';
import {
  copyDirSafe,
  readJsonc,
  rmDirSafe,
  writeJsonAtomic,
} from './fs-utils.js';
import { parseGitSource, runGit } from './git.js';
import {
  assertInsideRoot,
  assertValidSlug,
  expandHome,
  findNativeManifestPath,
  getBuiltinPluginsRoot,
  getGlobalConfigJsonPath,
  isBuiltinPath,
  normalizeSlug,
  resolveScopeRoot,
} from './paths.js';
import { readJsonConfig, writeJsonConfig } from './json-configs.js';
import type {
  ConvertOptions,
  ConvertReport,
  ForgeSourceMetadata,
  McpServerConfig,
  PluginManifest,
  PluginRuntimeHealth,
  PluginSummary,
  ScopeKind,
} from './types.js';

export { findNativeManifestPath, sanitizeManifest };

function readUserConfigEnabledMap(): Record<string, boolean> {
  // Read-only access to Antigravity's config.json — Forge never writes config.json.
  const cfgPath = getGlobalConfigJsonPath();
  const cfg = readJsonc<{ plugins?: Record<string, { enabled?: boolean }> }>(cfgPath, {});
  const out: Record<string, boolean> = {};
  if (cfg.plugins && typeof cfg.plugins === 'object') {
    for (const [dir, entry] of Object.entries(cfg.plugins)) {
      if (entry && typeof entry.enabled === 'boolean') {
        out[dir] = entry.enabled;
      }
    }
  }
  return out;
}

function inspectPluginDir(
  pluginPath: string,
  dir: string,
  isBuiltin: boolean,
  enabledMap: Record<string, boolean>,
  pathCache?: Map<string, boolean>
): PluginSummary | null {
  const manifestPath = findNativeManifestPath(pluginPath);
  if (!manifestPath) {
    return null;
  }

  const rawManifest = readJsonc<Record<string, unknown>>(manifestPath, {});
  const manifest = sanitizeManifest(rawManifest, dir);

  const skillsDir = path.join(pluginPath, 'skills');
  const skills: string[] = [];
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(skillsDir, entry.name, 'SKILL.md'))) {
        skills.push(entry.name);
      }
    }
  }

  const rulesDir = path.join(pluginPath, 'rules');
  const rules: string[] = [];
  if (fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        rules.push(entry.name);
      }
    }
  }

  const agentsDir = path.join(pluginPath, 'agents');
  const agents: string[] = [];
  if (fs.existsSync(agentsDir) && fs.statSync(agentsDir).isDirectory()) {
    for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        agents.push(entry.name);
      }
    }
  }

  const mcpPath = path.join(pluginPath, 'mcp_config.json');
  let mcpServers: string[] = [];
  if (fs.existsSync(mcpPath)) {
    const mcpData = readJsonc<{ mcpServers?: Record<string, unknown> }>(mcpPath, {});
    if (mcpData.mcpServers && typeof mcpData.mcpServers === 'object') {
      mcpServers = Object.keys(mcpData.mcpServers);
    }
  }

  const hasHooks = fs.existsSync(path.join(pluginPath, 'hooks.json'));
  const hasGit = fs.existsSync(path.join(pluginPath, '.git'));
  const forgeSourcePath = path.join(pluginPath, '.forge-source.json');
  const forgeSource = fs.existsSync(forgeSourcePath)
    ? readJsonc<ForgeSourceMetadata | undefined>(forgeSourcePath, undefined)
    : undefined;

  let hasLogo = false;
  if (manifest.logo) {
    if (/^https?:\/\//i.test(manifest.logo)) {
      hasLogo = true;
    } else {
      hasLogo = fs.existsSync(path.join(pluginPath, manifest.logo));
    }
  }

  const disabledInManifest = Boolean(manifest.disabled);
  const enabled =
    dir in enabledMap ? enabledMap[dir] : !disabledInManifest;
  const health = !isBuiltin ? checkPluginRuntimeHealth(pluginPath, pathCache) : undefined;

  return {
    dir,
    name: manifest.name || dir,
    displayName: manifest.displayName,
    description: manifest.description,
    version: manifest.version,
    author: manifest.author,
    homepage: manifest.homepage,
    repository: manifest.repository,
    logo: manifest.logo,
    suggestedPrompts: manifest.suggestedPrompts,
    disabledInManifest,
    path: pluginPath,
    isBuiltin,
    isSelf: !isBuiltin && dir === 'forge',
    enabled,
    hasGit,
    forgeSource,
    skills,
    rules,
    agents,
    mcpServers,
    hasHooks,
    hasLogo,
    ...(health ? { health } : {}),
  };
}

export function listPlugins(scopeRoot: string, includeBuiltin: boolean): PluginSummary[] {
  const enabledMap = readUserConfigEnabledMap();
  const pathCache = new Map<string, boolean>();
  const results: PluginSummary[] = [];

  const scanRoot = (pluginsParent: string, isBuiltin: boolean) => {
    if (!fs.existsSync(pluginsParent) || !fs.statSync(pluginsParent).isDirectory()) {
      return;
    }
    const entries = fs.readdirSync(pluginsParent, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(pluginsParent, entry.name);
      const summary = inspectPluginDir(fullPath, entry.name, isBuiltin, enabledMap, pathCache);
      if (summary) {
        results.push(summary);
      }
    }
  };

  scanRoot(path.join(scopeRoot, 'plugins'), false);
  if (includeBuiltin) {
    scanRoot(getBuiltinPluginsRoot(), true);
  }

  results.sort((a, b) => {
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return (a.displayName || a.name).localeCompare(b.displayName || b.name);
  });

  return results;
}

export function adaptPluginDirectory(
  pluginDir: string,
  fallbackSlug: string,
  repoUrl?: string
): ConvertReport {
  return convertPluginForAntigravity(pluginDir, fallbackSlug, {}, repoUrl);
}

function ensureNoNameCollision(
  scopeRoot: string,
  targetDir: string,
  manifestName: string
): void {
  const existing = listPlugins(scopeRoot, false);
  const conflict = existing.find((p) => p.name === manifestName && p.dir !== targetDir);
  if (conflict) {
    throw new Error(
      `Plugin name "${manifestName}" is already used by directory "${conflict.dir}". Rename the plugin or choose a distinct name so Antigravity does not drop one silently.`
    );
  }
}

function moveOrCopyDir(srcDir: string, destDir: string): void {
  try {
    fs.renameSync(srcDir, destDir);
  } catch {
    copyDirSafe(srcDir, destDir, { skipGit: false });
  }
}

function ensureMinimalManifest(pluginDir: string, dir: string, repoUrl?: string): void {
  if (!findNativeManifestPath(pluginDir)) {
    writeJsonAtomic(path.join(pluginDir, 'plugin.json'), {
      name: dir,
      version: '1.0.0',
      description: `Plugin imported into Forge (${dir}).`,
      ...(repoUrl ? { repository: repoUrl } : {}),
    });
  }
}

export async function installPluginFromGit(params: {
  url: string;
  branch?: string;
  subpath?: string;
  dirName?: string;
  scope: ScopeKind;
  workspacePath?: string;
  overwrite?: boolean;
  convertForAntigravity?: boolean;
  convertOptions?: ConvertOptions;
  dataDir: string;
}): Promise<{
  dir: string;
  path: string;
  name: string;
  convertReport?: ConvertReport;
  health: PluginRuntimeHealth;
}> {
  const parsed = parseGitSource(params.url, params.branch, params.subpath);
  const dir = assertValidSlug(
    params.dirName?.trim() ? params.dirName.trim() : parsed.suggestedSlug,
    'Plugin directory name'
  );

  if (dir === 'forge') {
    throw new Error('Cannot overwrite the active Forge plugin from inside Forge.');
  }

  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, true);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  fs.mkdirSync(pluginsRoot, { recursive: true });

  const destDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);
  if (fs.existsSync(destDir) && !params.overwrite) {
    throw new Error(`Plugin directory "${dir}" already exists. Enable overwrite to replace it.`);
  }

  const tmpRoot = path.join(
    params.dataDir,
    'tmp',
    `clone-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  const cloneDir = path.join(tmpRoot, 'repo');
  const stagingDir = path.join(tmpRoot, 'stage');
  fs.mkdirSync(tmpRoot, { recursive: true });

  try {
    const cloneArgs = ['clone', '--depth', '1'];
    if (parsed.branch) {
      cloneArgs.push('--branch', parsed.branch);
    }
    cloneArgs.push('--', parsed.repoUrl, cloneDir);
    await runGit(cloneArgs);

    let effectiveSubpath = parsed.subpath;
    if (effectiveSubpath) {
      let subpathTarget = assertInsideRoot(path.join(cloneDir, effectiveSubpath), cloneDir);
      if (!fs.existsSync(subpathTarget)) {
        throw new Error(`Subpath "${effectiveSubpath}" does not exist in ${parsed.repoUrl}.`);
      }
      if (fs.statSync(subpathTarget).isFile()) {
        subpathTarget = path.dirname(subpathTarget);
        effectiveSubpath = path.relative(cloneDir, subpathTarget).replace(/\\/g, '/');
      }
      copyDirSafe(subpathTarget, stagingDir, { skipGit: true });
      const meta: ForgeSourceMetadata = {
        url: parsed.repoUrl,
        ...(parsed.branch ? { branch: parsed.branch } : {}),
        ...(effectiveSubpath ? { subpath: effectiveSubpath } : {}),
        installedAt: new Date().toISOString(),
      };
      writeJsonAtomic(path.join(stagingDir, '.forge-source.json'), meta);
    } else {
      moveOrCopyDir(cloneDir, stagingDir);
    }

    let convertReport: ConvertReport | undefined;
    if (params.convertForAntigravity !== false) {
      convertReport = convertPluginForAntigravity(
        stagingDir,
        dir,
        params.convertOptions ?? {},
        parsed.repoUrl
      );
    } else {
      ensureMinimalManifest(stagingDir, dir, parsed.repoUrl);
    }

    const stagedManifestPath = findNativeManifestPath(stagingDir) || path.join(stagingDir, 'plugin.json');
    const stagedManifest = readJsonc<PluginManifest>(stagedManifestPath, {
      name: dir,
    });
    const manifestName = stagedManifest.name || dir;
    ensureNoNameCollision(scopeRoot, dir, manifestName);

    if (fs.existsSync(destDir)) {
      rmDirSafe(destDir);
    }
    moveOrCopyDir(stagingDir, destDir);

    const health = checkPluginRuntimeHealth(destDir);

    return {
      dir,
      path: destDir,
      name: manifestName,
      ...(convertReport ? { convertReport } : {}),
      health,
    };
  } finally {
    rmDirSafe(tmpRoot);
  }
}

export async function installPluginFromLocal(params: {
  sourcePath: string;
  mode: 'copy' | 'link';
  dirName?: string;
  scope: ScopeKind;
  workspacePath?: string;
  overwrite?: boolean;
  convertForAntigravity?: boolean;
  convertOptions?: ConvertOptions;
}): Promise<{
  dir: string;
  path: string;
  mode: 'copy' | 'link';
  convertReport?: ConvertReport;
  health: PluginRuntimeHealth;
}> {
  const resolvedSrc = path.resolve(expandHome(params.sourcePath.trim()));
  if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isDirectory()) {
    throw new Error(`Local plugin folder does not exist: ${resolvedSrc}`);
  }

  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, true);

  if (params.mode === 'link') {
    if (!findNativeManifestPath(resolvedSrc)) {
      throw new Error(
        `Linked local plugin folder must contain a plugin.json or .antigravity-plugin/plugin.json file: ${resolvedSrc}`
      );
    }
    const parentDir = path.dirname(resolvedSrc);
    const folderName = path.basename(resolvedSrc);
    const config = readJsonConfig(scopeRoot, 'plugins');

    const existingParent = config.entries.find(
      (e) => path.resolve(expandHome(e.path)) === path.resolve(parentDir)
    );
    if (existingParent) {
      if (existingParent.include_only && !existingParent.include_only.includes(folderName)) {
        existingParent.include_only.push(folderName);
      }
      if (existingParent.exclude) {
        existingParent.exclude = existingParent.exclude.filter((p) => p !== folderName);
      }
    } else {
      config.entries.push({
        path: parentDir,
        include_only: [folderName],
      });
    }

    writeJsonConfig(scopeRoot, 'plugins', config);
    const health = checkPluginRuntimeHealth(resolvedSrc);
    return { dir: folderName, path: resolvedSrc, mode: 'link', health };
  }

  const dir = assertValidSlug(
    params.dirName?.trim() || normalizeSlug(path.basename(resolvedSrc)),
    'Plugin directory name'
  );
  if (dir === 'forge') {
    throw new Error('Cannot overwrite the active Forge plugin directory.');
  }

  const pluginsRoot = path.join(scopeRoot, 'plugins');
  fs.mkdirSync(pluginsRoot, { recursive: true });
  const destDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (fs.existsSync(destDir) && !params.overwrite) {
    throw new Error(`Plugin directory "${dir}" already exists. Enable overwrite to replace it.`);
  }

  const tempStageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-local-'));
  const tempCopy = path.join(tempStageRoot, dir);
  let convertReport: ConvertReport | undefined;
  try {
    copyDirSafe(resolvedSrc, tempCopy, { skipGit: false });
    if (params.convertForAntigravity !== false) {
      convertReport = convertPluginForAntigravity(tempCopy, dir, params.convertOptions ?? {});
    } else {
      ensureMinimalManifest(tempCopy, dir);
    }
    const stagedManifestPath = findNativeManifestPath(tempCopy) || path.join(tempCopy, 'plugin.json');
    const stagedManifest = readJsonc<PluginManifest>(stagedManifestPath, {
      name: dir,
    });
    ensureNoNameCollision(scopeRoot, dir, stagedManifest.name || dir);

    if (fs.existsSync(destDir)) {
      rmDirSafe(destDir);
    }
    moveOrCopyDir(tempCopy, destDir);
  } finally {
    rmDirSafe(tempStageRoot);
  }

  const health = checkPluginRuntimeHealth(destDir);

  return {
    dir,
    path: destDir,
    mode: 'copy',
    ...(convertReport ? { convertReport } : {}),
    health,
  };
}

export function convertInstalledPlugin(params: {
  dir: string;
  scope: ScopeKind;
  workspacePath?: string;
  options?: ConvertOptions;
}): ConvertReport {
  const dir = assertValidSlug(params.dir, 'Plugin directory');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (isBuiltinPath(pluginDir)) {
    throw new Error('Built-in plugins are read-only.');
  }
  if (!fs.existsSync(pluginDir) || !fs.statSync(pluginDir).isDirectory()) {
    throw new Error(`Plugin "${dir}" not found.`);
  }

  return convertPluginForAntigravity(pluginDir, dir, params.options ?? {});
}

export function createPlugin(params: {
  dirName: string;
  name?: string;
  displayName?: string;
  description?: string;
  version?: string;
  author?: string;
  homepage?: string;
  repository?: string;
  suggestedPrompts?: string[];
  scope: ScopeKind;
  workspacePath?: string;
}): { dir: string; path: string } {
  const dir = assertValidSlug(params.dirName, 'Plugin directory name');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, true);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  fs.mkdirSync(pluginsRoot, { recursive: true });

  const destDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);
  if (fs.existsSync(destDir)) {
    throw new Error(`Plugin "${dir}" already exists.`);
  }

  const manifestName = params.name?.trim() ? assertValidSlug(params.name, 'Plugin name') : dir;
  ensureNoNameCollision(scopeRoot, dir, manifestName);

  const manifest = sanitizeManifest(
    {
      name: manifestName,
      displayName: params.displayName,
      description: params.description || `Custom plugin: ${manifestName}.`,
      version: params.version || '1.0.0',
      author: params.author,
      homepage: params.homepage,
      repository: params.repository,
      suggestedPrompts: params.suggestedPrompts,
    },
    manifestName
  );

  fs.mkdirSync(destDir, { recursive: true });
  writeJsonAtomic(path.join(destDir, 'plugin.json'), manifest);
  return { dir, path: destDir };
}

export function editPluginManifest(params: {
  dir: string;
  manifest: Record<string, unknown>;
  scope: ScopeKind;
  workspacePath?: string;
}): { dir: string; manifest: PluginManifest } {
  const dir = assertValidSlug(params.dir, 'Plugin directory');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (isBuiltinPath(pluginDir)) {
    throw new Error('Built-in plugins are read-only.');
  }
  const manifestPath = findNativeManifestPath(pluginDir);
  if (!manifestPath) {
    throw new Error(`Plugin "${dir}" not found.`);
  }

  const existing = readJsonc<Record<string, unknown>>(manifestPath, {});
  const mergedRaw = { ...existing, ...params.manifest };
  const sanitized = sanitizeManifest(mergedRaw, dir);
  ensureNoNameCollision(scopeRoot, dir, sanitized.name || dir);

  writeJsonAtomic(manifestPath, sanitized);
  return { dir, manifest: sanitized };
}

function snapshotMcpUserCredentials(
  pluginDir: string
): Record<string, { env?: Record<string, string>; headers?: Record<string, string> }> {
  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath) || !fs.statSync(mcpPath).isFile()) return {};
  const data = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(mcpPath, {});
  const servers =
    data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers)
      ? data.mcpServers
      : {};
  const out: Record<string, { env?: Record<string, string>; headers?: Record<string, string> }> = {};
  for (const [name, cfg] of Object.entries(servers)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const hasEnv = cfg.env && typeof cfg.env === 'object' && Object.keys(cfg.env).length > 0;
    const hasHeaders =
      cfg.headers && typeof cfg.headers === 'object' && Object.keys(cfg.headers).length > 0;
    if (hasEnv || hasHeaders) {
      out[name] = {
        ...(hasEnv ? { env: { ...cfg.env } } : {}),
        ...(hasHeaders ? { headers: { ...cfg.headers } } : {}),
      };
    }
  }
  return out;
}

function isPlaceholderOrEmptyValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^\$\{[^}]+\}$/.test(trimmed) || /^<[^>]+>$/.test(trimmed)) return true;
  return /^(?:your[_-]|replace[_-]|change[_-]|insert[_-]|todo|placeholder|xxx)/i.test(trimmed);
}

function mergeRestoredRecord(
  current: Record<string, string> | undefined,
  saved: Record<string, string>,
  mode: 'verbatim' | 'fill_empty'
): { next: Record<string, string>; changed: boolean } {
  const next: Record<string, string> = { ...(current || {}) };
  let changed = false;
  for (const [k, v] of Object.entries(saved)) {
    if (mode === 'verbatim') {
      if (next[k] !== v) {
        next[k] = v;
        changed = true;
      }
    } else if (!isPlaceholderOrEmptyValue(v)) {
      if (!(k in next) || isPlaceholderOrEmptyValue(String(next[k] ?? ''))) {
        if (next[k] !== v) {
          next[k] = v;
          changed = true;
        }
      }
    }
  }
  return { next, changed };
}

function restoreMcpUserCredentials(
  pluginDir: string,
  saved: Record<string, { env?: Record<string, string>; headers?: Record<string, string> }>,
  mode: 'verbatim' | 'fill_empty'
): void {
  if (Object.keys(saved).length === 0) return;
  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath) || !fs.statSync(mcpPath).isFile()) return;
  const data = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(mcpPath, {});
  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
    return;
  }
  let changed = false;
  for (const [name, creds] of Object.entries(saved)) {
    const cfg = data.mcpServers[name];
    if (!cfg || typeof cfg !== 'object') continue;
    if (creds.env && Object.keys(creds.env).length > 0) {
      const res = mergeRestoredRecord(cfg.env, creds.env, mode);
      if (res.changed) {
        cfg.env = res.next;
        changed = true;
      }
    }
    if (creds.headers && Object.keys(creds.headers).length > 0) {
      const res = mergeRestoredRecord(cfg.headers, creds.headers, mode);
      if (res.changed) {
        cfg.headers = res.next;
        changed = true;
      }
    }
  }
  if (changed) {
    writeJsonAtomic(mcpPath, data);
    syncMcpLedgerHash(pluginDir, mcpPath);
  }
}

export async function updatePluginGit(params: {
  dir: string;
  scope: ScopeKind;
  workspacePath?: string;
  dataDir: string;
}): Promise<{
  dir: string;
  path: string;
  output: string;
  updated: boolean;
  reconverted: boolean;
  convertActionsCount: number;
  convertSummary?: string;
  health: PluginRuntimeHealth;
  rebuildRecommended: boolean;
  rebuildCommand?: string;
  rebuildReason?: string;
}> {
  const dir = assertValidSlug(params.dir, 'Plugin directory');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (isBuiltinPath(pluginDir)) {
    throw new Error('Built-in plugins cannot be updated via Git.');
  }
  if (!fs.existsSync(pluginDir)) {
    throw new Error(`Plugin "${dir}" not found.`);
  }

  if (fs.existsSync(path.join(pluginDir, '.git'))) {
    const ledger = readConvertLedger(pluginDir);
    const savedMcpCreds = snapshotMcpUserCredentials(pluginDir);
    const modifiedPathsToRestore: string[] = [];

    const reconvertAndRestore = (restoreMode: 'verbatim' | 'fill_empty'): ConvertReport | undefined => {
      if (!ledger) return undefined;
      const report = convertPluginForAntigravity(pluginDir, dir, ledger.options, ledger.repoUrl);
      restoreMcpUserCredentials(pluginDir, savedMcpCreds, restoreMode);
      if (ledger.preservedExcludedPaths && ledger.preservedExcludedPaths.length > 0) {
        recordPreservedExcludedPathsInLedger(pluginDir, ledger.preservedExcludedPaths);
      }
      return report;
    };

    if (ledger) {
      // Verify every Forge-modified tracked file still matches Forge's post-conversion SHA-256 hash
      // before cleaning anything so manual user edits are never overwritten.
      for (const [relPath, expectedHash] of Object.entries(ledger.modifiedFiles)) {
        const absPath = assertInsideRoot(path.join(pluginDir, relPath), pluginDir);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
          throw new Error(
            `Cannot update "${dir}" via git pull because tracked file "${relPath}" was deleted locally. Restore or commit it before updating.`
          );
        }
        const currentHash = sha256File(absPath);
        if (currentHash !== expectedHash) {
          throw new Error(
            `Cannot update "${dir}" via git pull because "${relPath}" was manually edited after Forge converted it. Commit, stash, or revert your edits before updating.`
          );
        }
        modifiedPathsToRestore.push(relPath);
      }

      removeLedgerCreatedFiles(pluginDir, ledger);
      if (modifiedPathsToRestore.length > 0) {
        await runGit(['checkout', '--', ...modifiedPathsToRestore], pluginDir);
      }
    }

    const statusRes = await runGit(['status', '--porcelain'], pluginDir);
    const dirtyLines = statusRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    if (dirtyLines.length > 0) {
      try {
        reconvertAndRestore('verbatim');
      } catch {
        // best effort restore
      }
      const preview = dirtyLines.slice(0, 6).join(', ');
      throw new Error(
        `Cannot update "${dir}" via git pull because the working tree has unrelated local modifications (${preview}). Commit, stash, or revert them before updating.`
      );
    }

    let beforeHead = '';
    try {
      beforeHead = (await runGit(['rev-parse', 'HEAD'], pluginDir)).stdout.trim();
    } catch {
      beforeHead = '';
    }

    let stdout = '';
    let stderr = '';
    try {
      const pullRes = await runGit(['pull', '--ff-only'], pluginDir);
      stdout = pullRes.stdout;
      stderr = pullRes.stderr;
    } catch (err) {
      try {
        reconvertAndRestore('verbatim');
      } catch {
        // best effort restore
      }
      throw err;
    }

    let afterHead = '';
    try {
      afterHead = (await runGit(['rev-parse', 'HEAD'], pluginDir)).stdout.trim();
    } catch {
      afterHead = beforeHead;
    }
    const updated = Boolean(beforeHead && afterHead && beforeHead !== afterHead);

    let convertReport: ConvertReport | undefined;
    if (ledger) {
      convertReport = reconvertAndRestore(
        ledger.options?.preferPrebuiltMcp ? 'verbatim' : 'fill_empty'
      );
    } else {
      const hasNativeManifest = Boolean(findNativeManifestPath(pluginDir));
      const formats = detectPluginFormats(pluginDir);
      const hasForeignMarkers = formats.some(
        (f) => f !== 'Antigravity' && f !== 'Generic Repository'
      );
      if (!hasNativeManifest || hasForeignMarkers) {
        convertReport = convertPluginForAntigravity(pluginDir, dir, {});
      }
    }

    const rawHealth = checkPluginRuntimeHealth(pluginDir);
    const rebuildCheck = await detectRebuildRecommendedAfterUpdate(pluginDir, updated);
    const health: PluginRuntimeHealth = rebuildCheck.rebuildRecommended
      ? {
          ...rawHealth,
          workingDir: rawHealth.workingDir || pluginDir,
          rebuildRecommended: true,
          ...(rawHealth.suggestedCommand || rebuildCheck.suggestedCommand
            ? { suggestedCommand: rawHealth.suggestedCommand || rebuildCheck.suggestedCommand }
            : {}),
        }
      : rawHealth;

    const convertActionsCount = convertReport?.actions.length ?? 0;

    return {
      dir,
      path: pluginDir,
      output: stdout.trim() || stderr.trim() || 'Already up to date.',
      updated,
      reconverted: convertActionsCount > 0,
      convertActionsCount,
      ...(convertReport ? { convertSummary: convertReport.summary } : {}),
      health,
      rebuildRecommended: rebuildCheck.rebuildRecommended,
      ...(rebuildCheck.suggestedCommand ? { rebuildCommand: rebuildCheck.suggestedCommand } : {}),
      ...(rebuildCheck.reason ? { rebuildReason: rebuildCheck.reason } : {}),
    };
  }

  const forgeSourcePath = path.join(pluginDir, '.forge-source.json');
  if (fs.existsSync(forgeSourcePath)) {
    const source = readJsonc<ForgeSourceMetadata>(forgeSourcePath, {
      url: '',
      installedAt: '',
    });
    if (!source.url) {
      throw new Error('Plugin metadata is missing its source repository URL.');
    }
    const ledger = readConvertLedger(pluginDir);
    const savedMcpCreds = snapshotMcpUserCredentials(pluginDir);
    const res = await installPluginFromGit({
      url: source.url,
      branch: source.branch,
      subpath: source.subpath,
      dirName: dir,
      scope: params.scope,
      workspacePath: params.workspacePath,
      overwrite: true,
      convertForAntigravity: true,
      convertOptions: ledger?.options,
      dataDir: params.dataDir,
    });
    restoreMcpUserCredentials(
      pluginDir,
      savedMcpCreds,
      ledger?.options?.preferPrebuiltMcp ? 'verbatim' : 'fill_empty'
    );
    const rebuildCheck = await detectRebuildRecommendedAfterUpdate(pluginDir, true);
    const health: PluginRuntimeHealth = rebuildCheck.rebuildRecommended
      ? {
          ...res.health,
          workingDir: res.health.workingDir || pluginDir,
          rebuildRecommended: true,
          ...(res.health.suggestedCommand || rebuildCheck.suggestedCommand
            ? { suggestedCommand: res.health.suggestedCommand || rebuildCheck.suggestedCommand }
            : {}),
        }
      : res.health;
    const convertActionsCount = res.convertReport?.actions.length ?? 0;

    return {
      dir,
      path: pluginDir,
      output: `Re-synced from ${source.url}${source.subpath ? ` (${source.subpath})` : ''}.`,
      updated: true,
      reconverted: convertActionsCount > 0,
      convertActionsCount,
      ...(res.convertReport ? { convertSummary: res.convertReport.summary } : {}),
      health,
      rebuildRecommended: rebuildCheck.rebuildRecommended,
      ...(rebuildCheck.suggestedCommand ? { rebuildCommand: rebuildCheck.suggestedCommand } : {}),
      ...(rebuildCheck.reason ? { rebuildReason: rebuildCheck.reason } : {}),
    };
  }

  throw new Error(`Plugin "${dir}" is not linked to a Git repository.`);
}

export function applyPrebuiltMcpFromServerJson(params: {
  dir: string;
  scope: ScopeKind;
  workspacePath?: string;
  serverName?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}): {
  dir: string;
  path: string;
  serverName: string;
  commandPreview: string;
  config: McpServerConfig;
  health: PluginRuntimeHealth;
} {
  const dir = assertValidSlug(params.dir, 'Plugin directory');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (isBuiltinPath(pluginDir)) {
    throw new Error('Built-in plugins are read-only.');
  }
  if (dir === 'forge') {
    throw new Error('Cannot replace the active Forge server configuration.');
  }
  if (!fs.existsSync(pluginDir) || !fs.statSync(pluginDir).isDirectory()) {
    throw new Error(`Plugin "${dir}" not found.`);
  }

  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  const existedBefore = fs.existsSync(mcpPath) && fs.statSync(mcpPath).isFile();
  const existingData = existedBefore
    ? readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(mcpPath, {})
    : {};
  const existingMap: Record<string, McpServerConfig> =
    existingData.mcpServers &&
    typeof existingData.mcpServers === 'object' &&
    !Array.isArray(existingData.mcpServers)
      ? { ...existingData.mcpServers }
      : {};

  const existingKeys = Object.keys(existingMap);
  const preferredName =
    params.serverName?.trim() || (existingKeys.length === 1 ? existingKeys[0] : undefined);
  const prebuilt = detectServerJsonPrebuilt(pluginDir, preferredName);
  if (!prebuilt) {
    throw new Error(`No official MCP server.json prebuilt package was found in "${dir}".`);
  }

  const targetName = prebuilt.serverName;
  const prevCfg = existingMap[targetName];

  const mergedEnv: Record<string, string> = {};
  for (const ev of prebuilt.envVars) {
    if (ev.default !== undefined && ev.default !== '') {
      mergedEnv[ev.name] = ev.default;
    }
  }
  if (prevCfg?.env && typeof prevCfg.env === 'object') {
    for (const [k, v] of Object.entries(prevCfg.env)) {
      if (String(v).trim()) mergedEnv[k] = String(v);
    }
  }
  if (params.env && typeof params.env === 'object') {
    for (const [k, v] of Object.entries(params.env)) {
      const key = k.trim();
      if (key && String(v).trim()) mergedEnv[key] = String(v);
    }
  }

  const mergedHeaders: Record<string, string> = {};
  for (const hd of prebuilt.headers) {
    if (hd.default !== undefined && hd.default !== '') {
      mergedHeaders[hd.name] = hd.default;
    }
  }
  if (prevCfg?.headers && typeof prevCfg.headers === 'object') {
    for (const [k, v] of Object.entries(prevCfg.headers)) {
      if (String(v).trim()) mergedHeaders[k] = String(v);
    }
  }
  if (params.headers && typeof params.headers === 'object') {
    for (const [k, v] of Object.entries(params.headers)) {
      const key = k.trim();
      if (key && String(v).trim()) mergedHeaders[key] = String(v);
    }
  }

  const nextConfig: McpServerConfig = {
    ...prebuilt.config,
    ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
    ...(Object.keys(mergedHeaders).length > 0 ? { headers: mergedHeaders } : {}),
  };

  existingMap[targetName] = nextConfig;
  writeJsonAtomic(mcpPath, { mcpServers: existingMap });
  recordPrebuiltMcpInLedger(pluginDir, existedBefore, mcpPath);

  const health = checkPluginRuntimeHealth(pluginDir);
  return {
    dir,
    path: pluginDir,
    serverName: targetName,
    commandPreview: prebuilt.commandPreview,
    config: nextConfig,
    health,
  };
}

export function deletePlugin(params: {
  dir: string;
  scope: ScopeKind;
  workspacePath?: string;
}): { dir: string } {
  const dir = assertValidSlug(params.dir, 'Plugin directory');
  const { scopeRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginDir = assertInsideRoot(path.join(pluginsRoot, dir), pluginsRoot);

  if (isBuiltinPath(pluginDir)) {
    throw new Error('Built-in plugins cannot be uninstalled.');
  }
  if (!fs.existsSync(pluginDir)) {
    throw new Error(`Plugin "${dir}" does not exist.`);
  }

  rmDirSafe(pluginDir);
  return { dir };
}
