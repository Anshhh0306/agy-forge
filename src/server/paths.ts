import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ScopeKind, WorkspaceInfo } from './types.js';

const AGENT_DIR_CANDIDATES = ['.agents', '.agent', '_agents', '_agent'] as const;

export function getGlobalRoot(): string {
  return path.join(os.homedir(), '.gemini', 'config');
}

export function getBuiltinPluginsRoot(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'builtin', 'plugins');
}

export function getGlobalConfigJsonPath(): string {
  return path.join(getGlobalRoot(), 'config.json');
}

export function resolveDataDir(argv: string[]): string {
  let rawDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir' && i + 1 < argv.length) {
      rawDir = argv[i + 1];
      break;
    }
    if (arg.startsWith('--data-dir=')) {
      rawDir = arg.slice('--data-dir='.length);
      break;
    }
  }

  const trimmed = rawDir.trim();
  const resolved =
    !trimmed || trimmed.includes('${PLUGIN_DATA}')
      ? path.join(getGlobalRoot(), '.forge-data')
      : path.resolve(expandHome(trimmed));

  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') {
    return os.homedir();
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function inspectWorkspace(rawWorkspacePath: string): WorkspaceInfo {
  const normalized = path.resolve(expandHome(rawWorkspacePath.trim()));
  const exists = fs.existsSync(normalized) && fs.statSync(normalized).isDirectory();
  if (exists) {
    for (const candidate of AGENT_DIR_CANDIDATES) {
      const candidatePath = path.join(normalized, candidate);
      if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isDirectory()) {
        return {
          path: normalized,
          exists: true,
          agentDirName: candidate,
          agentDirPath: candidatePath,
        };
      }
    }
  }
  return {
    path: normalized,
    exists,
    agentDirName: '.agents',
    agentDirPath: path.join(normalized, '.agents'),
  };
}

export function resolveScopeRoot(
  scope: ScopeKind,
  workspacePath?: string,
  createWorkspaceAgentsDir = false
): { scopeRoot: string; workspaceRoot?: string; agentDirName?: string } {
  if (scope === 'global') {
    const globalRoot = getGlobalRoot();
    fs.mkdirSync(globalRoot, { recursive: true });
    return { scopeRoot: globalRoot };
  }

  if (!workspacePath || !workspacePath.trim()) {
    throw new Error('Workspace scope requires an active workspace path.');
  }

  const info = inspectWorkspace(workspacePath);
  if (!info.exists) {
    throw new Error(`Workspace directory does not exist: ${info.path}`);
  }

  if (createWorkspaceAgentsDir) {
    fs.mkdirSync(info.agentDirPath, { recursive: true });
  }

  return {
    scopeRoot: info.agentDirPath,
    workspaceRoot: info.path,
    agentDirName: info.agentDirName,
  };
}

export function normalizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'custom-item';
}

export function assertValidSlug(slug: string, label = 'Slug'): string {
  const trimmed = slug.trim();
  if (!trimmed) {
    throw new Error(`${label} is required.`);
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`${label} cannot contain path separators or traversal segments.`);
  }
  if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(trimmed)) {
    throw new Error(
      `${label} "${trimmed}" must start with a lowercase letter or digit and contain only lowercase letters, digits, hyphens, or underscores (max 64 chars).`
    );
  }
  return trimmed;
}

export function assertValidFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) {
    throw new Error('File name is required.');
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error('File name cannot contain path separators.');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(trimmed)) {
    throw new Error(`Invalid file name "${trimmed}".`);
  }
  return trimmed;
}

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveExistingAncestorRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const tail: string[] = [];
  let current = resolved;

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    tail.unshift(path.basename(current));
    current = parent;
  }

  const realAncestor = fs.realpathSync(current);
  return path.join(realAncestor, ...tail);
}

export function assertInsideRoot(targetPath: string, allowedRoot: string, allowEqual = false): string {
  const rootReal = resolveExistingAncestorRealpath(allowedRoot);
  const targetReal = resolveExistingAncestorRealpath(targetPath);

  const rootCmp = normalizeForComparison(rootReal);
  const targetCmp = normalizeForComparison(targetReal);

  const rel = path.relative(rootCmp, targetCmp);
  if (rel === '' && !allowEqual) {
    throw new Error(`Path "${targetPath}" must be inside "${allowedRoot}".`);
  }
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path "${targetPath}" escapes allowed root "${allowedRoot}".`);
  }
  return path.resolve(targetPath);
}

export function isBuiltinPath(targetPath: string): boolean {
  return /[\\/]builtin[\\/]plugins([\\/]|$)/i.test(path.resolve(targetPath));
}

export function findNativeManifestPath(pluginPath: string): string | null {
  // Antigravity gives .antigravity-plugin/plugin.json precedence over root plugin.json.
  const subManifest = path.join(pluginPath, '.antigravity-plugin', 'plugin.json');
  if (fs.existsSync(subManifest) && fs.statSync(subManifest).isFile()) {
    return subManifest;
  }
  const rootManifest = path.join(pluginPath, 'plugin.json');
  if (fs.existsSync(rootManifest) && fs.statSync(rootManifest).isFile()) {
    return rootManifest;
  }
  return null;
}
