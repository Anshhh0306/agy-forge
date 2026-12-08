import fs from 'node:fs';
import path from 'node:path';
import { parseJsoncString, readJsonc, writeJsonAtomic } from './fs-utils.js';
import {
  assertInsideRoot,
  assertValidSlug,
  findNativeManifestPath,
  getBuiltinPluginsRoot,
  isBuiltinPath,
  resolveScopeRoot,
} from './paths.js';
import type {
  HookHandler,
  HookMatcherGroup,
  HookSpec,
  HookTargetBundle,
  ScopeKind,
} from './types.js';

const GROUPED_EVENTS = ['PreToolUse', 'PostToolUse'] as const;
const FLAT_EVENTS = ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop'] as const;

function sanitizeHandlers(list: unknown, contextLabel: string): HookHandler[] {
  if (!Array.isArray(list)) {
    throw new Error(`${contextLabel} must be an array of hook handlers.`);
  }
  const out: HookHandler[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      throw new Error(`Invalid handler in ${contextLabel}.`);
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw.command !== 'string' || !raw.command.trim()) {
      throw new Error(`Hook handler in ${contextLabel} must specify a non-empty "command".`);
    }
    const handler: HookHandler = {
      type: 'command',
      command: raw.command.trim(),
    };
    if (raw.timeout !== undefined && raw.timeout !== null && raw.timeout !== '') {
      const timeoutNum = Number(raw.timeout);
      if (!Number.isFinite(timeoutNum) || timeoutNum <= 0) {
        throw new Error(`Hook handler timeout in ${contextLabel} must be a positive number.`);
      }
      handler.timeout = Math.round(timeoutNum);
    }
    out.push(handler);
  }
  return out;
}

function sanitizeHookSpec(raw: unknown, hookName: string): HookSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Hook "${hookName}" must be a JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  const spec: HookSpec = {};

  if (typeof obj.enabled === 'boolean') {
    spec.enabled = obj.enabled;
  }

  for (const evt of FLAT_EVENTS) {
    if (obj[evt] !== undefined) {
      const handlers = sanitizeHandlers(obj[evt], `${hookName}.${evt}`);
      if (handlers.length > 0) {
        spec[evt] = handlers;
      }
    }
  }

  for (const evt of GROUPED_EVENTS) {
    if (obj[evt] !== undefined) {
      const rawGroups = obj[evt];
      if (!Array.isArray(rawGroups)) {
        throw new Error(`${hookName}.${evt} must be an array of { matcher, hooks } groups.`);
      }
      const groups: HookMatcherGroup[] = [];
      for (const grp of rawGroups) {
        if (!grp || typeof grp !== 'object') {
          throw new Error(`Invalid group in ${hookName}.${evt}.`);
        }
        const gObj = grp as Record<string, unknown>;
        const matcher = typeof gObj.matcher === 'string' ? gObj.matcher : '*';
        const handlers = sanitizeHandlers(gObj.hooks, `${hookName}.${evt}[${matcher}]`);
        if (handlers.length > 0) {
          groups.push({ matcher, hooks: handlers });
        }
      }
      if (groups.length > 0) {
        spec[evt] = groups;
      }
    }
  }

  return spec;
}

function validateHooksFileObject(raw: unknown): Record<string, HookSpec> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('hooks.json must be a JSON object keyed by hook name.');
  }
  const out: Record<string, HookSpec> = {};
  for (const [hookName, spec] of Object.entries(raw as Record<string, unknown>)) {
    const cleanName = assertValidSlug(hookName, 'Hook name');
    out[cleanName] = sanitizeHookSpec(spec, cleanName);
  }
  return out;
}

function resolveHooksFilePath(
  scope: ScopeKind,
  workspacePath: string | undefined,
  target: 'scope' | 'plugin',
  pluginDir: string | undefined,
  createScopeDir: boolean
): string {
  const { scopeRoot } = resolveScopeRoot(scope, workspacePath, createScopeDir);
  if (target === 'scope') {
    return assertInsideRoot(path.join(scopeRoot, 'hooks.json'), scopeRoot);
  }
  if (!pluginDir) {
    throw new Error('Plugin directory is required when target is "plugin".');
  }
  const cleanDir = assertValidSlug(pluginDir, 'Plugin directory');
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginRoot = assertInsideRoot(path.join(pluginsRoot, cleanDir), pluginsRoot);
  if (isBuiltinPath(pluginRoot)) {
    throw new Error('Built-in plugin hooks cannot be modified.');
  }
  if (!findNativeManifestPath(pluginRoot)) {
    throw new Error(`Plugin "${cleanDir}" does not exist.`);
  }
  return assertInsideRoot(path.join(pluginRoot, 'hooks.json'), pluginRoot);
}

export function listHookBundles(scopeRoot: string, includeBuiltin: boolean): HookTargetBundle[] {
  const bundles: HookTargetBundle[] = [];

  const readBundle = (
    filePath: string,
    target: 'scope' | 'plugin',
    label: string,
    isBuiltin: boolean,
    pluginDir?: string
  ) => {
    const exists = fs.existsSync(filePath);
    const rawJson = exists ? fs.readFileSync(filePath, 'utf8') : '{\n}\n';
    const hooks = exists ? readJsonc<Record<string, HookSpec>>(filePath, {}) : {};
    bundles.push({
      target,
      pluginDir,
      label,
      filePath,
      isBuiltin,
      exists,
      hooks,
      rawJson,
    });
  };

  readBundle(path.join(scopeRoot, 'hooks.json'), 'scope', 'Scope hooks.json', false);

  const userPluginsDir = path.join(scopeRoot, 'plugins');
  if (fs.existsSync(userPluginsDir) && fs.statSync(userPluginsDir).isDirectory()) {
    for (const entry of fs.readdirSync(userPluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!findNativeManifestPath(path.join(userPluginsDir, entry.name))) continue;
      const hooksPath = path.join(userPluginsDir, entry.name, 'hooks.json');
      readBundle(hooksPath, 'plugin', `Plugin: ${entry.name}`, false, entry.name);
    }
  }

  if (includeBuiltin) {
    const builtinRoot = getBuiltinPluginsRoot();
    if (fs.existsSync(builtinRoot) && fs.statSync(builtinRoot).isDirectory()) {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const hooksPath = path.join(builtinRoot, entry.name, 'hooks.json');
        if (fs.existsSync(hooksPath)) {
          readBundle(hooksPath, 'plugin', `Built-in: ${entry.name}`, true, entry.name);
        }
      }
    }
  }

  return bundles;
}

export function saveHook(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  hookName: string;
  originalName?: string;
  spec: HookSpec;
}): { hookName: string; filePath: string } {
  const hookName = assertValidSlug(params.hookName, 'Hook name');
  const sanitizedSpec = sanitizeHookSpec(params.spec, hookName);
  const filePath = resolveHooksFilePath(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );

  const hooksMap = readJsonc<Record<string, HookSpec>>(filePath, {});
  if (params.originalName && params.originalName !== hookName) {
    delete hooksMap[params.originalName];
  }
  hooksMap[hookName] = sanitizedSpec;
  writeJsonAtomic(filePath, hooksMap);

  return { hookName, filePath };
}

export function toggleHook(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  hookName: string;
  enabled: boolean;
}): { hookName: string; enabled: boolean } {
  const hookName = assertValidSlug(params.hookName, 'Hook name');
  const filePath = resolveHooksFilePath(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  if (!fs.existsSync(filePath)) {
    throw new Error(`Hooks file not found: ${filePath}`);
  }
  const hooksMap = readJsonc<Record<string, HookSpec>>(filePath, {});
  if (!hooksMap[hookName]) {
    throw new Error(`Hook "${hookName}" not found.`);
  }
  hooksMap[hookName] = {
    ...hooksMap[hookName],
    enabled: params.enabled,
  };
  writeJsonAtomic(filePath, hooksMap);
  return { hookName, enabled: params.enabled };
}

export function saveHooksRaw(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  rawJson: string;
}): { filePath: string; count: number } {
  let parsed: unknown;
  try {
    parsed = parseJsoncString<unknown>(params.rawJson);
  } catch (err) {
    throw new Error(`Invalid JSON/JSONC in hooks editor: ${(err as Error).message}`);
  }
  const validated = validateHooksFileObject(parsed);
  const filePath = resolveHooksFilePath(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );
  writeJsonAtomic(filePath, validated);
  return { filePath, count: Object.keys(validated).length };
}

export function deleteHook(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  hookName: string;
}): { hookName: string } {
  const hookName = assertValidSlug(params.hookName, 'Hook name');
  const filePath = resolveHooksFilePath(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const hooksMap = readJsonc<Record<string, HookSpec>>(filePath, {});
  if (!(hookName in hooksMap)) {
    throw new Error(`Hook "${hookName}" not found.`);
  }
  delete hooksMap[hookName];
  writeJsonAtomic(filePath, hooksMap);
  return { hookName };
}
