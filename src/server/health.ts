import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { convertRegistryServer } from './discover.js';
import { readJsonc } from './fs-utils.js';
import { runGit } from './git.js';
import { expandHome } from './paths.js';
import type {
  HookHandler,
  McpServerConfig,
  PluginRuntimeHealth,
  PrebuiltMcpOption,
  RuntimeHealthIssue,
  RuntimeHealthStatus,
} from './types.js';

const NODE_BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m.slice(5) : `node:${m}`)),
]);

const SCRIPT_RUNNER_COMMANDS = new Set([
  'node',
  'node.exe',
  'bun',
  'bun.exe',
  'deno',
  'deno.exe',
  'tsx',
  'tsx.cmd',
  'ts-node',
  'ts-node.cmd',
  'python',
  'python.exe',
  'python3',
  'python3.exe',
  'py',
  'py.exe',
  'sh',
  'bash',
]);

const FLAGS_WITH_VALUE = new Set([
  '-e',
  '--eval',
  '-p',
  '--print',
  '-c',
  '-m',
  '-r',
  '--require',
  '--import',
  '--loader',
  '--env-file',
  '--conditions',
  '--max-old-space-size',
  '--data-dir',
  '--cwd',
  '--directory',
  '--project',
  '-C',
]);

const JS_TS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
const LOCAL_SCRIPT_EXTS = new Set([...JS_TS_EXTS, '.py', '.sh', '.ps1', '.bat', '.cmd']);

interface PackageJsonShape {
  name?: string;
  version?: string;
  bin?: string | Record<string, unknown>;
  workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, unknown>;
  scripts?: Record<string, unknown>;
  engines?: { node?: unknown };
  volta?: { node?: unknown };
}

function splitNpmPkgSpec(spec: string): { name: string; tagOrVersion?: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { name: '' };
  if (trimmed.startsWith('@')) {
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx < 0) return { name: trimmed };
    const atIdx = trimmed.indexOf('@', slashIdx + 1);
    if (atIdx < 0) return { name: trimmed };
    return { name: trimmed.slice(0, atIdx), tagOrVersion: trimmed.slice(atIdx + 1) };
  }
  const atIdx = trimmed.indexOf('@');
  if (atIdx < 0) return { name: trimmed };
  return { name: trimmed.slice(0, atIdx), tagOrVersion: trimmed.slice(atIdx + 1) };
}

function listWorkspacePackageDirs(rootDir: string, pkg: PackageJsonShape): string[] {
  const patterns = Array.isArray(pkg.workspaces)
    ? pkg.workspaces
    : pkg.workspaces && typeof pkg.workspaces === 'object' && Array.isArray(pkg.workspaces.packages)
      ? pkg.workspaces.packages
      : [];
  const out: string[] = [];
  for (const rawPat of patterns) {
    if (typeof rawPat !== 'string') continue;
    const pat = rawPat.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!pat || pat.startsWith('!')) continue;
    if (pat.endsWith('/*')) {
      const parentRel = pat.slice(0, -2);
      const parentDir = path.resolve(rootDir, parentRel);
      if (!isInsideDir(parentDir, rootDir) && path.resolve(parentDir) !== path.resolve(rootDir)) {
        continue;
      }
      if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) continue;
      for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sub = path.join(parentDir, entry.name);
        if (fs.existsSync(path.join(sub, 'package.json'))) {
          out.push(sub);
        }
      }
    } else if (!pat.includes('*')) {
      const direct = path.resolve(rootDir, pat);
      if (isInsideDir(direct, rootDir) && fs.existsSync(path.join(direct, 'package.json'))) {
        out.push(direct);
      }
    }
  }
  return out;
}

function checkPackageDirMatch(
  pkgDir: string,
  name: string,
  tagOrVersion?: string
): {
  matchesLocalPkg: boolean;
  willHijack: boolean;
  pkgName: string;
  pkgDir: string;
  localVersion?: string;
  binTarget?: string;
} {
  const pkgPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgPath) || !fs.statSync(pkgPath).isFile()) {
    return { matchesLocalPkg: false, willHijack: false, pkgName: name, pkgDir };
  }
  const pkg = readJsonc<PackageJsonShape>(pkgPath, {});
  const localName = typeof pkg.name === 'string' ? pkg.name.trim() : '';
  const localVersion = typeof pkg.version === 'string' ? pkg.version.trim() : undefined;

  let binTarget: string | undefined;
  let matchesBin = false;
  if (typeof pkg.bin === 'string' && pkg.bin.trim() && localName === name) {
    matchesBin = true;
    binTarget = path.resolve(pkgDir, pkg.bin.trim());
  } else if (pkg.bin && typeof pkg.bin === 'object' && !Array.isArray(pkg.bin)) {
    const binVal = pkg.bin[name];
    if (typeof binVal === 'string' && binVal.trim()) {
      matchesBin = true;
      binTarget = path.resolve(pkgDir, binVal.trim());
    } else if (localName === name) {
      const firstBin = Object.values(pkg.bin).find(
        (v): v is string => typeof v === 'string' && v.trim().length > 0
      );
      if (firstBin) binTarget = path.resolve(pkgDir, firstBin.trim());
    }
  }

  const matchesLocalPkg = localName === name || matchesBin;
  if (!matchesLocalPkg) {
    return { matchesLocalPkg: false, willHijack: false, pkgName: name, pkgDir };
  }

  const willHijack =
    !tagOrVersion || (Boolean(localVersion) && tagOrVersion === localVersion);
  return {
    matchesLocalPkg: true,
    willHijack,
    pkgName: name,
    pkgDir,
    localVersion,
    binTarget,
  };
}

export function inspectLocalNpmSelfHijack(
  dirPath: string,
  rawPkgSpec: string
): {
  matchesLocalPkg: boolean;
  willHijack: boolean;
  pkgName: string;
  pkgDir?: string;
  localVersion?: string;
  binTarget?: string;
} {
  const { name, tagOrVersion } = splitNpmPkgSpec(rawPkgSpec);
  if (!name) return { matchesLocalPkg: false, willHijack: false, pkgName: '' };

  const rootMatch = checkPackageDirMatch(dirPath, name, tagOrVersion);
  if (rootMatch.matchesLocalPkg) {
    return rootMatch;
  }

  // Also inspect monorepo npm/yarn/pnpm workspaces declared in root package.json
  // (e.g. upstash/context7 workspaces: ["packages/*"] where packages/mcp defines @upstash/context7-mcp).
  const rootPkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(rootPkgPath) && fs.statSync(rootPkgPath).isFile()) {
    const rootPkg = readJsonc<PackageJsonShape>(rootPkgPath, {});
    for (const wsDir of listWorkspacePackageDirs(dirPath, rootPkg)) {
      const wsMatch = checkPackageDirMatch(wsDir, name, tagOrVersion);
      if (wsMatch.matchesLocalPkg) {
        return wsMatch;
      }
    }
  }

  return { matchesLocalPkg: false, willHijack: false, pkgName: name };
}

const NPX_VALUE_FLAGS = new Set([
  '-p',
  '--package',
  '-c',
  '--call',
  '--registry',
  '--userconfig',
  '--cache',
  '--prefix',
  '-w',
  '--workspace',
]);

function findNpxPackageArg(args: unknown[]): { index: number; spec: string; inlineFlag?: string } | null {
  let expectFlag: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (expectFlag) {
      const flag = expectFlag;
      expectFlag = null;
      if (flag === '-p' || flag === '--package') {
        return { index: i, spec: trimmed };
      }
      continue;
    }

    if (trimmed.startsWith('--package=')) {
      const spec = trimmed.slice('--package='.length).trim();
      if (spec) return { index: i, spec, inlineFlag: '--package=' };
      continue;
    }

    if (trimmed.startsWith('-')) {
      if (NPX_VALUE_FLAGS.has(trimmed)) {
        expectFlag = trimmed;
      }
      continue;
    }

    return { index: i, spec: trimmed };
  }
  return null;
}

export function pinNpxPackageIfSelfHijack(
  pluginDir: string,
  config: McpServerConfig
): { config: McpServerConfig; pinnedPkg?: string } {
  if (
    typeof config.command !== 'string' ||
    (config.command !== 'npx' && config.command.toLowerCase() !== 'npx.cmd') ||
    !Array.isArray(config.args)
  ) {
    return { config };
  }
  const hit = findNpxPackageArg(config.args);
  if (!hit) return { config };
  const hijack = inspectLocalNpmSelfHijack(pluginDir, hit.spec);
  if (!hijack.willHijack || !hijack.pkgName) {
    return { config };
  }
  const nextArgs = [...config.args];
  nextArgs[hit.index] = `${hit.inlineFlag || ''}${hijack.pkgName}@latest`;
  return { config: { ...config, args: nextArgs }, pinnedPkg: hijack.pkgName };
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export function parseNodeSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: match[2] !== undefined ? Number(match[2]) : 0,
    patch: match[3] !== undefined ? Number(match[3]) : 0,
  };
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function matchesSingleComparator(current: ParsedSemver, rawComp: string): boolean | null {
  const comp = rawComp.trim();
  if (!comp || comp === '*' || comp.toLowerCase() === 'x') return true;

  // Wildcard forms like 20.x, 20.*, 20.12.x
  const wildcard = comp.match(/^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(x|\*))?$/i);
  if (wildcard && (comp.includes('x') || comp.includes('X') || comp.includes('*'))) {
    const maj = Number(wildcard[1]);
    if (current.major !== maj) return false;
    if (wildcard[2] && wildcard[2].toLowerCase() !== 'x' && wildcard[2] !== '*') {
      return current.minor === Number(wildcard[2]);
    }
    return true;
  }

  const m = comp.match(/^(>=|<=|>|<|\^|~|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
  if (!m) return null;

  const op = m[1] || '=';
  const hasMinor = m[3] !== undefined;
  const hasPatch = m[4] !== undefined;
  const target: ParsedSemver = {
    major: Number(m[2]),
    minor: hasMinor ? Number(m[3]) : 0,
    patch: hasPatch ? Number(m[4]) : 0,
  };

  const cmp = compareSemver(current, target);
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '>':
      if (!hasMinor) return current.major > target.major;
      if (!hasPatch) return current.major > target.major || (current.major === target.major && current.minor > target.minor);
      return cmp > 0;
    case '<=':
      if (!hasMinor) return current.major <= target.major;
      if (!hasPatch) return current.major < target.major || (current.major === target.major && current.minor <= target.minor);
      return cmp <= 0;
    case '<':
      return cmp < 0;
    case '=':
      if (!hasMinor) return current.major === target.major;
      if (!hasPatch) return current.major === target.major && current.minor === target.minor;
      return cmp === 0;
    case '^': {
      if (cmp < 0) return false;
      if (target.major > 0) return current.major === target.major;
      if (target.minor > 0) return current.major === 0 && current.minor === target.minor;
      return current.major === 0 && current.minor === 0 && current.patch === target.patch;
    }
    case '~': {
      if (cmp < 0) return false;
      if (!hasMinor) return current.major === target.major;
      return current.major === target.major && current.minor === target.minor;
    }
    default:
      return null;
  }
}

export function satisfiesNodeRange(range: string, currentVersion = process.version): boolean {
  const current = parseNodeSemver(currentVersion);
  if (!current) return true;
  const clauses = range
    .split('||')
    .map((c) => c.trim())
    .filter(Boolean);
  if (clauses.length === 0) return true;

  let anyParsedClause = false;
  for (const clause of clauses) {
    // Handle hyphen range "18.0.0 - 22.0.0"
    const hyphen = clause.match(/^([^\s]+)\s+-\s+([^\s]+)$/);
    if (hyphen) {
      const low = matchesSingleComparator(current, `>=${hyphen[1]}`);
      const high = matchesSingleComparator(current, `<=${hyphen[2]}`);
      if (low !== null && high !== null) {
        anyParsedClause = true;
        if (low && high) return true;
      }
      continue;
    }

    const parts = clause.split(/\s+/).filter(Boolean);
    let clauseParsed = true;
    let clauseMatches = true;
    for (const part of parts) {
      const matched = matchesSingleComparator(current, part);
      if (matched === null) {
        clauseParsed = false;
        break;
      }
      if (!matched) {
        clauseMatches = false;
      }
    }
    if (clauseParsed) {
      anyParsedClause = true;
      if (clauseMatches) return true;
    }
  }

  // Fail open if the range syntax is exotic/unrecognized to guarantee zero false positives.
  return !anyParsedClause;
}

export function readPinnedNodeVersion(dirPath: string): { raw: string; source: string } | null {
  const pinFiles = ['.nvmrc', '.node-version'] as const;
  for (const file of pinFiles) {
    const full = path.join(dirPath, file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    try {
      const line = fs
        .readFileSync(full, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (line && /^v?\d+(?:\.\d+){0,2}$/i.test(line)) {
        return { raw: line.replace(/^v/i, ''), source: file };
      }
    } catch {
      // ignore unreadable pin files
    }
  }

  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
    const pkg = readJsonc<PackageJsonShape>(pkgPath, {});
    const voltaNode = typeof pkg.volta?.node === 'string' ? pkg.volta.node.trim() : '';
    if (voltaNode && /^v?\d+(?:\.\d+){0,2}$/i.test(voltaNode)) {
      return { raw: voltaNode.replace(/^v/i, ''), source: 'package.json volta.node' };
    }
  }

  return null;
}

function matchesPinnedNodeVersion(pinnedRaw: string, currentVersion = process.version): boolean {
  const current = parseNodeSemver(currentVersion);
  if (!current) return true;
  const match = pinnedRaw.trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
  if (!match) return true;
  const pMajor = Number(match[1]);
  if (current.major !== pMajor) return false;
  if (match[2] !== undefined && current.minor !== Number(match[2])) return false;
  if (match[3] !== undefined && current.patch !== Number(match[3])) return false;
  return true;
}

export function detectServerJsonPrebuilt(
  pluginDir: string,
  preferredServerName?: string
): PrebuiltMcpOption | undefined {
  if (!pluginDir) return undefined;
  const serverJsonPath = path.join(pluginDir, 'server.json');
  if (!fs.existsSync(serverJsonPath) || !fs.statSync(serverJsonPath).isFile()) {
    return undefined;
  }

  const raw = readJsonc<Record<string, unknown>>(serverJsonPath, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const hasPackages = Array.isArray(raw.packages) && raw.packages.length > 0;
  const hasRemotes = Array.isArray(raw.remotes) && raw.remotes.length > 0;
  if (typeof raw.name !== 'string' || !raw.name.trim() || (!hasPackages && !hasRemotes)) {
    return undefined;
  }

  const parsed = convertRegistryServer(raw);
  if (!parsed || parsed.installOptions.length === 0) {
    return undefined;
  }

  // Prefer Streamable HTTP remotes or npm/pypi/oci packages; avoid direct legacy SSE when a bridge or package exists.
  const candidates = parsed.installOptions.filter((opt) => !opt.isLegacySse || opt.transport === 'stdio');
  const chosen =
    candidates.find((opt) => opt.id.startsWith('pkg-npm-')) ||
    candidates.find((opt) => opt.id.startsWith('pkg-pypi-')) ||
    candidates.find((opt) => opt.transport === 'http' && !opt.isLegacySse) ||
    candidates[0] ||
    parsed.installOptions[0];
  if (!chosen) return undefined;

  let packageName = parsed.suggestedServerName;
  if (Array.isArray(raw.packages) && raw.packages.length > 0) {
    const firstPkg = raw.packages[0] as Record<string, unknown> | undefined;
    if (firstPkg && typeof firstPkg.identifier === 'string' && firstPkg.identifier.trim()) {
      packageName = firstPkg.identifier.trim();
    }
  }

  // When a cloned repo's local package.json declares the same npm package name/bin as server.json,
  // running bare `npx -y <pkg>` inside pluginDir causes npm's libnpmexec to hijack the local unbuilt
  // checkout instead of fetching the published npm package. Appending `@latest` bypasses local hijack.
  const finalConfig: McpServerConfig =
    chosen.transport === 'stdio' && chosen.id.startsWith('pkg-npm-')
      ? pinNpxPackageIfSelfHijack(pluginDir, chosen.config).config
      : chosen.config;

  const commandPreview =
    chosen.transport === 'http'
      ? finalConfig.url || finalConfig.serverUrl || ''
      : [finalConfig.command, ...(finalConfig.args || [])].filter(Boolean).join(' ');
  if (!commandPreview) return undefined;

  const requiresUserInput =
    chosen.envVars.some((e) => e.isRequired && !e.default) ||
    chosen.headers.some((h) => h.isRequired && !h.default);

  return {
    source: 'server.json',
    serverName: preferredServerName || parsed.suggestedServerName,
    packageName,
    label: chosen.label,
    commandPreview,
    transport: chosen.transport,
    config: finalConfig,
    envVars: chosen.envVars,
    headers: chosen.headers,
    requiresUserInput,
  };
}

const WIN_STUB_PRONE_ALIASES = new Set(['python.exe', 'python3.exe', 'bash.exe']);
const winAliasProbeCache = new Map<string, boolean>();

export type PathLookupResult = 'found' | 'missing' | 'windows_alias_stub';

function verifyWinStubExecutable(candidate: string): boolean {
  const key = candidate.toLowerCase();
  const cached = winAliasProbeCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let ok = false;
  try {
    execFileSync(candidate, ['--version'], {
      stdio: 'ignore',
      timeout: 2500,
      windowsHide: true,
    });
    ok = true;
  } catch {
    ok = false;
  }
  winAliasProbeCache.set(key, ok);
  return ok;
}

function inspectWinCandidate(
  candidate: string,
  probeStub: (exePath: string) => boolean = verifyWinStubExecutable
): PathLookupResult {
  const base = path.basename(candidate).toLowerCase();
  try {
    if (!fs.statSync(candidate).isFile()) {
      return 'missing';
    }
    if (
      process.platform === 'win32' &&
      base === 'bash.exe' &&
      candidate.toLowerCase().includes('\\system32\\')
    ) {
      return probeStub(candidate) ? 'found' : 'windows_alias_stub';
    }
    return 'found';
  } catch (err) {
    if (process.platform === 'win32' && (err as NodeJS.ErrnoException)?.code === 'EACCES') {
      // Windows Store App Execution Aliases (e.g. WindowsApps\wt.exe, python3.exe, bash.exe)
      // are NTFS reparse points where statSync throws EACCES while lstatSync succeeds.
      try {
        const lstat = fs.lstatSync(candidate);
        if (!lstat.isSymbolicLink() || lstat.isDirectory()) {
          return 'missing';
        }
        if (WIN_STUB_PRONE_ALIASES.has(base)) {
          return probeStub(candidate) ? 'found' : 'windows_alias_stub';
        }
        return 'found';
      } catch {
        return 'missing';
      }
    }
    return 'missing';
  }
}

function resolveCandidateWithWinExts(
  candidate: string,
  probeStub: (exePath: string) => boolean = verifyWinStubExecutable
): PathLookupResult {
  const direct = inspectWinCandidate(candidate, probeStub);
  if (direct !== 'missing') {
    return direct;
  }
  if (process.platform === 'win32' && !path.extname(candidate)) {
    const pathExtRaw = process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD';
    const exts = pathExtRaw
      .split(';')
      .map((e) => e.trim())
      .filter(Boolean);
    for (const ext of exts) {
      const hit = inspectWinCandidate(`${candidate}${ext}`, probeStub);
      if (hit !== 'missing') {
        return hit;
      }
    }
  }
  return 'missing';
}

function fileExistsWithWinExts(candidate: string): boolean {
  return resolveCandidateWithWinExts(candidate) === 'found';
}

export function resolveCommandInPath(
  command: string,
  cache?: Map<string, PathLookupResult | boolean>,
  options?: {
    envPath?: string;
    probeStub?: (exePath: string) => boolean;
  }
): PathLookupResult {
  const key = process.platform === 'win32' ? command.toLowerCase() : command;
  const useCache = !options?.envPath && !options?.probeStub;
  if (useCache && cache && cache.has(key)) {
    const cached = cache.get(key);
    return typeof cached === 'string' ? cached : cached ? 'found' : 'missing';
  }

  const envPath = options?.envPath ?? process.env.PATH ?? process.env.Path ?? '';
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  let result: PathLookupResult = 'missing';

  for (const dir of dirs) {
    const candidate = path.join(dir, command);
    if (process.platform === 'win32') {
      const hit = resolveCandidateWithWinExts(candidate, options?.probeStub);
      if (hit !== 'missing') {
        result = hit;
        break;
      }
    } else if (fs.existsSync(candidate)) {
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) {
          result = 'found';
          break;
        }
      } catch {
        // not executable
      }
    }
  }

  if (useCache) {
    cache?.set(key, result);
  }
  return result;
}

export function isCommandInPath(
  command: string,
  cache?: Map<string, PathLookupResult | boolean>
): boolean {
  return resolveCommandInPath(command, cache) === 'found';
}

export function getCommandSeparator(platform: NodeJS.Platform = process.platform): string {
  // Windows PowerShell 5.1 (default on Windows) does not support `&&`; `; ` works in both PS 5.1 and PS 7+.
  return platform === 'win32' ? '; ' : ' && ';
}

export function formatCopyableDirCommand(
  dirPath: string,
  rawCmd: string,
  platform: NodeJS.Platform = process.platform
): string {
  const cleanDir = dirPath.replace(/"/g, '\\"');
  const sep = getCommandSeparator(platform);
  return `cd "${cleanDir}"${sep}${rawCmd}`;
}

export function detectProjectBuildCommand(
  dirPath: string,
  platform: NodeJS.Platform = process.platform
): {
  rawCommand?: string;
  copyableCommand?: string;
  hasBuildStep: boolean;
  ecosystem?: 'node' | 'python' | 'rust' | 'go';
} {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { hasBuildStep: false };
  }

  const sep = getCommandSeparator(platform);
  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
    const pkg = readJsonc<PackageJsonShape>(pkgPath, {});
    const hasBuildScript =
      typeof pkg.scripts?.build === 'string' && pkg.scripts.build.trim().length > 0;

    let rawCommand: string;
    if (fs.existsSync(path.join(dirPath, 'pnpm-lock.yaml'))) {
      rawCommand = hasBuildScript ? `pnpm install${sep}pnpm run build` : 'pnpm install';
    } else if (fs.existsSync(path.join(dirPath, 'package-lock.json'))) {
      rawCommand = hasBuildScript ? `npm ci${sep}npm run build` : 'npm ci';
    } else if (fs.existsSync(path.join(dirPath, 'yarn.lock'))) {
      rawCommand = hasBuildScript ? `yarn install${sep}yarn build` : 'yarn install';
    } else {
      rawCommand = hasBuildScript ? `npm install${sep}npm run build` : 'npm install';
    }

    return {
      rawCommand,
      copyableCommand: formatCopyableDirCommand(dirPath, rawCommand, platform),
      hasBuildStep: hasBuildScript,
      ecosystem: 'node',
    };
  }

  if (fs.existsSync(path.join(dirPath, 'uv.lock'))) {
    const rawCommand = 'uv sync';
    return {
      rawCommand,
      copyableCommand: formatCopyableDirCommand(dirPath, rawCommand, platform),
      hasBuildStep: true,
      ecosystem: 'python',
    };
  }

  if (fs.existsSync(path.join(dirPath, 'pyproject.toml'))) {
    const rawCommand = 'pip install -e .';
    return {
      rawCommand,
      copyableCommand: formatCopyableDirCommand(dirPath, rawCommand, platform),
      hasBuildStep: true,
      ecosystem: 'python',
    };
  }

  if (fs.existsSync(path.join(dirPath, 'Cargo.toml'))) {
    const rawCommand = 'cargo build --release';
    return {
      rawCommand,
      copyableCommand: formatCopyableDirCommand(dirPath, rawCommand, platform),
      hasBuildStep: true,
      ecosystem: 'rust',
    };
  }

  if (fs.existsSync(path.join(dirPath, 'go.mod'))) {
    const rawCommand = 'go build ./...';
    return {
      rawCommand,
      copyableCommand: formatCopyableDirCommand(dirPath, rawCommand, platform),
      hasBuildStep: true,
      ecosystem: 'go',
    };
  }

  return { hasBuildStep: false };
}

function substituteRootVar(value: string, pluginDir?: string): string {
  let out = value.trim();
  if (pluginDir) {
    out = out
      .replace(/\$\{PLUGIN_ROOT\}/g, pluginDir)
      .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginDir)
      .replace(/\$\{(?:EXTENSION_PATH|extensionPath)\}/g, pluginDir);
  }
  return expandHome(out);
}

function isInsideDir(targetPath: string, rootDir: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function toPosixRelative(targetPath: string, rootDir?: string): string {
  if (rootDir && isInsideDir(targetPath, rootDir)) {
    return path.relative(rootDir, targetPath).replace(/\\/g, '/');
  }
  return targetPath.replace(/\\/g, '/');
}

function extractBarePackageName(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/') || trimmed.startsWith('node:')) {
    return null;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.includes('://')) {
    return null;
  }
  if (trimmed.startsWith('@')) {
    const parts = trimmed.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  }
  return trimmed.split('/')[0] || null;
}

function findImportedDeclaredDependency(
  scriptPath: string,
  declaredDeps: Set<string>
): string | null {
  if (declaredDeps.size === 0) return null;
  let content: string;
  try {
    const stat = fs.statSync(scriptPath);
    // Avoid scanning massive single-file bundles (> 512 KB) unnecessarily,
    // though even scanning them wouldn't match external bare deps if bundled.
    if (stat.size > 512 * 1024) {
      return null;
    }
    content = fs.readFileSync(scriptPath, 'utf8');
  } catch {
    return null;
  }

  const patterns = [
    /(?:^|[\s;])import\s+(?:[^'"\n;]+?\s+from\s+)?['"]([^'"\n]+)['"]/gm,
    /(?:^|[\s;])export\s+[^'"\n;]+?\s+from\s+['"]([^'"\n]+)['"]/gm,
    /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const pkgName = extractBarePackageName(match[1]);
      if (!pkgName || NODE_BUILTINS.has(pkgName)) continue;
      if (declaredDeps.has(pkgName)) {
        return pkgName;
      }
    }
  }
  return null;
}

function findMissingDistRefInLauncher(
  scriptPath: string,
  pluginDir: string
): string | null {
  try {
    const stat = fs.statSync(scriptPath);
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    const content = fs.readFileSync(scriptPath, 'utf8');
    const regex = /['"`]((?:\.\.?\/)+(?:dist|build)\/[^'"`\s]+?\.(?:js|mjs|cjs))['"`]/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const relRef = match[1];
      const resolved = path.resolve(path.dirname(scriptPath), relRef);
      if (isInsideDir(resolved, pluginDir) && !fs.existsSync(resolved)) {
        return toPosixRelative(resolved, pluginDir);
      }
    }
  } catch {
    // ignore read errors
  }
  return null;
}

function resolveServerBaseDir(cfg: McpServerConfig, pluginDir?: string): string | undefined {
  if (typeof cfg.cwd === 'string' && cfg.cwd.trim()) {
    const expanded = substituteRootVar(cfg.cwd, pluginDir);
    if (path.isAbsolute(expanded)) {
      return path.resolve(expanded);
    }
    if (pluginDir) {
      return path.resolve(pluginDir, expanded);
    }
  }
  return pluginDir ? path.resolve(pluginDir) : undefined;
}

function isLikelyLocalFileArg(rawArg: string, commandBase: string): boolean {
  if (/\$\{(?:PLUGIN_ROOT|CLAUDE_PLUGIN_ROOT|EXTENSION_PATH|extensionPath)\}/.test(rawArg)) {
    return true;
  }
  if (rawArg.startsWith('./') || rawArg.startsWith('.\\') || rawArg.startsWith('../') || rawArg.startsWith('..\\')) {
    return true;
  }
  if (path.isAbsolute(rawArg)) {
    return true;
  }
  if (SCRIPT_RUNNER_COMMANDS.has(commandBase)) {
    const ext = path.extname(rawArg).toLowerCase();
    if (LOCAL_SCRIPT_EXTS.has(ext)) {
      return true;
    }
    if (/^(?:dist|build|scripts|\.venv|venv)[\\/]/i.test(rawArg)) {
      return true;
    }
  }
  return false;
}

function findNearestProjectBuild(
  targetFilePath: string,
  stopDir: string
): { copyableCommand?: string; projectDir?: string } {
  const stopResolved = path.resolve(stopDir);
  let cursor = path.dirname(path.resolve(targetFilePath));
  for (let depth = 0; depth < 6; depth += 1) {
    if (
      cursor !== stopResolved &&
      !isInsideDir(cursor, stopResolved)
    ) {
      break;
    }
    if (fs.existsSync(cursor) && fs.statSync(cursor).isDirectory()) {
      const build = detectProjectBuildCommand(cursor);
      if (build.copyableCommand) {
        return { copyableCommand: build.copyableCommand, projectDir: cursor };
      }
    }
    if (cursor === stopResolved) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return {};
}

export function checkMcpServerHealth(
  serverName: string,
  cfg: McpServerConfig,
  pluginDir?: string,
  pathCache?: Map<string, PathLookupResult | boolean>
): PluginRuntimeHealth {
  // Remote HTTP servers have no local runtime binary or build artifact to verify.
  if (
    (typeof cfg.url === 'string' && cfg.url.trim()) ||
    (typeof cfg.serverUrl === 'string' && cfg.serverUrl.trim())
  ) {
    return { status: 'healthy', issues: [] };
  }

  const rawCommand = typeof cfg.command === 'string' ? cfg.command.trim() : '';
  if (!rawCommand) {
    return { status: 'healthy', issues: [] };
  }

  const issues: RuntimeHealthIssue[] = [];
  const baseDir = resolveServerBaseDir(cfg, pluginDir);
  const projectBuild = baseDir ? detectProjectBuildCommand(baseDir) : { hasBuildStep: false };

  const expandedCmd = substituteRootVar(rawCommand, pluginDir);
  const commandIsPath =
    expandedCmd.includes('/') ||
    expandedCmd.includes('\\') ||
    path.isAbsolute(expandedCmd) ||
    rawCommand.startsWith('.');

  const localFilesToCheck: Array<{ resolved: string; display: string }> = [];

  if (commandIsPath) {
    const resolvedCmd = path.isAbsolute(expandedCmd)
      ? path.resolve(expandedCmd)
      : baseDir
        ? path.resolve(baseDir, expandedCmd)
        : path.resolve(expandedCmd);

    if (!fileExistsWithWinExts(resolvedCmd)) {
      const insideBase = Boolean(baseDir && isInsideDir(resolvedCmd, baseDir));
      issues.push({
        kind: insideBase ? 'missing_entrypoint' : 'missing_runtime',
        serverName,
        reason: insideBase
          ? `Missing file: ${toPosixRelative(resolvedCmd, baseDir)}`
          : `Executable not found: ${resolvedCmd}`,
        ...(insideBase && projectBuild.copyableCommand
          ? { suggestedCommand: projectBuild.copyableCommand }
          : {}),
      });
    } else if (baseDir && isInsideDir(resolvedCmd, baseDir)) {
      localFilesToCheck.push({
        resolved: resolvedCmd,
        display: toPosixRelative(resolvedCmd, baseDir),
      });
    }
  } else {
    const lookup = resolveCommandInPath(expandedCmd, pathCache);
    if (lookup === 'windows_alias_stub') {
      issues.push({
        kind: 'missing_runtime',
        serverName,
        reason: `Command "${expandedCmd}" resolves to a Windows Store / WSL stub alias instead of a working runtime. Install it or disable App Execution Aliases in Windows Settings.`,
      });
    } else if (lookup === 'missing') {
      issues.push({
        kind: 'missing_runtime',
        serverName,
        reason: `Command "${expandedCmd}" not found in PATH`,
      });
    }
  }

  const commandBase = path.basename(expandedCmd).toLowerCase();
  if (process.platform === 'win32' && commandBase.endsWith('.sh')) {
    issues.push({
      kind: 'platform_warning',
      serverName,
      reason: `MCP server "${serverName}" invokes Unix shell script "${path.basename(expandedCmd)}", which requires WSL, macOS, or Linux (not native Windows).`,
    });
  }
  const args = Array.isArray(cfg.args) ? cfg.args : [];
  let skipNextArg = false;

  for (const rawArg of args) {
    if (typeof rawArg !== 'string') continue;
    const trimmedArg = rawArg.trim();
    if (!trimmedArg) continue;

    if (skipNextArg) {
      skipNextArg = false;
      continue;
    }
    if (trimmedArg.startsWith('-')) {
      if (FLAGS_WITH_VALUE.has(trimmedArg)) {
        skipNextArg = true;
      }
      continue;
    }

    // Do not treat unresolved non-root variables (like ${PLUGIN_DATA}) as local file entrypoints.
    if (/\$\{(?!PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT\}|EXTENSION_PATH\}|extensionPath\})/.test(trimmedArg)) {
      continue;
    }

    if (!isLikelyLocalFileArg(trimmedArg, commandBase)) {
      // For script runners (node/python), once we encounter a non-flag argument that isn't a local file
      // (or after finding the first script file), stop treating later positional args as script entrypoints
      // unless they explicitly use ${PLUGIN_ROOT}.
      continue;
    }

    const expandedArg = substituteRootVar(trimmedArg, pluginDir);
    if (!path.isAbsolute(expandedArg) && !baseDir) continue;

    const resolvedArg = path.isAbsolute(expandedArg)
      ? path.resolve(expandedArg)
      : path.resolve(baseDir!, expandedArg);

    const insideBase = Boolean(baseDir && isInsideDir(resolvedArg, baseDir));
    if (!insideBase && !trimmedArg.includes('${PLUGIN_ROOT}') && !trimmedArg.includes('${CLAUDE_PLUGIN_ROOT}')) {
      continue;
    }

    if (!fileExistsWithWinExts(resolvedArg)) {
      const nearestBuild =
        baseDir && insideBase ? findNearestProjectBuild(resolvedArg, baseDir) : {};
      const suggestedCmd = nearestBuild.copyableCommand || projectBuild.copyableCommand;
      issues.push({
        kind: 'missing_entrypoint',
        serverName,
        reason: `Missing file: ${toPosixRelative(resolvedArg, baseDir)}`,
        ...(suggestedCmd ? { suggestedCommand: suggestedCmd } : {}),
      });
    } else {
      localFilesToCheck.push({
        resolved: resolvedArg,
        display: toPosixRelative(resolvedArg, baseDir),
      });
    }
  }

  // For existing local JS/TS entrypoints inside baseDir:
  // 1) Check launcher scripts that statically reference a missing ../dist/... or ./dist/... runtime (e.g. REA).
  // 2) Check unbundled scripts importing declared package.json dependencies when node_modules/ is missing.
  if (baseDir && localFilesToCheck.length > 0) {
    const pkgPath = path.join(baseDir, 'package.json');
    const pkg =
      fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()
        ? readJsonc<PackageJsonShape>(pkgPath, {})
        : null;
    const declaredDeps = new Set<string>(
      pkg?.dependencies && typeof pkg.dependencies === 'object'
        ? Object.keys(pkg.dependencies)
        : []
    );
    const hasNodeModules = fs.existsSync(path.join(baseDir, 'node_modules'));

    for (const fileInfo of localFilesToCheck) {
      const ext = path.extname(fileInfo.resolved).toLowerCase();
      if (!JS_TS_EXTS.has(ext)) continue;

      const missingDist = findMissingDistRefInLauncher(fileInfo.resolved, baseDir);
      if (missingDist) {
        const alreadyReported = issues.some((i) => i.reason === `Missing file: ${missingDist}`);
        if (!alreadyReported) {
          issues.push({
            kind: 'missing_entrypoint',
            serverName,
            reason: `Missing file: ${missingDist}`,
            ...(projectBuild.copyableCommand
              ? { suggestedCommand: projectBuild.copyableCommand }
              : {}),
          });
        }
        continue;
      }

      if (!hasNodeModules && declaredDeps.size > 0) {
        const importedDep = findImportedDeclaredDependency(fileInfo.resolved, declaredDeps);
        if (importedDep) {
          issues.push({
            kind: 'missing_dependencies',
            serverName,
            reason: `node_modules/ not found (${fileInfo.display} imports "${importedDep}")`,
            ...(projectBuild.copyableCommand
              ? { suggestedCommand: projectBuild.copyableCommand }
              : {}),
          });
        }
      }
    }
  }

  // Detect npx local-checkout self-hijack:
  // If `npx -y <pkg>` runs with cwd = baseDir where package.json defines the same `<pkg>` name/bin
  // and the local checkout is unbuilt (missing dist/ or launcher target), npx will execute the broken
  // local checkout instead of fetching the published npm package unless `@latest` is appended.
  if (baseDir && (commandBase === 'npx' || commandBase === 'npx.cmd')) {
    const npxPkgArg = findNpxPackageArg(args)?.spec;
    if (npxPkgArg) {
      const hijack = inspectLocalNpmSelfHijack(baseDir, npxPkgArg);
      if (hijack.willHijack) {
        const checkDir = hijack.pkgDir || baseDir;
        const pkgBuild = detectProjectBuildCommand(checkDir);
        const localUnbuilt =
          (hijack.binTarget && !fs.existsSync(hijack.binTarget)) ||
          (hijack.binTarget && Boolean(findMissingDistRefInLauncher(hijack.binTarget, checkDir))) ||
          (pkgBuild.hasBuildStep &&
            !fs.existsSync(path.join(checkDir, 'dist')) &&
            !fs.existsSync(path.join(checkDir, 'build')));
        if (localUnbuilt) {
          issues.push({
            kind: 'missing_entrypoint',
            serverName,
            reason: `npx "${npxPkgArg}" hijacks this unbuilt local folder because package.json defines "${hijack.pkgName}" here — use "${hijack.pkgName}@latest" to run the published npm package.`,
            ...(pkgBuild.copyableCommand
              ? { suggestedCommand: pkgBuild.copyableCommand }
              : projectBuild.copyableCommand
                ? { suggestedCommand: projectBuild.copyableCommand }
                : {}),
          });
        }
      }
    }
  }

  // Node version checks:
  // 1) Runtime engines.node mismatch for local Node-based servers inside baseDir.
  // 2) .nvmrc / .node-version / volta.node mismatch ONLY when a source build is actually needed (0 false positives on healthy plugins).
  if (baseDir) {
    const isNodeCommand =
      commandBase === 'node' ||
      commandBase === 'node.exe' ||
      commandBase === 'tsx' ||
      commandBase === 'tsx.cmd' ||
      commandBase === 'ts-node' ||
      commandBase === 'ts-node.cmd';
    const hasBuildProblem = issues.some(
      (i) => i.kind === 'missing_entrypoint' || i.kind === 'missing_dependencies'
    );

    const pkgPath = path.join(baseDir, 'package.json');
    if (
      (isNodeCommand || localFilesToCheck.length > 0) &&
      fs.existsSync(pkgPath) &&
      fs.statSync(pkgPath).isFile()
    ) {
      const pkg = readJsonc<PackageJsonShape>(pkgPath, {});
      const enginesNode = typeof pkg.engines?.node === 'string' ? pkg.engines.node.trim() : '';
      if (enginesNode && !satisfiesNodeRange(enginesNode, process.version)) {
        issues.push({
          kind: 'node_version_mismatch',
          serverName,
          reason: `Requires Node ${enginesNode} (package.json engines.node), but your PC runs Node ${process.version}.`,
        });
      }
    }

    if (hasBuildProblem && projectBuild.ecosystem === 'node') {
      const pinned = readPinnedNodeVersion(baseDir);
      if (pinned && !matchesPinnedNodeVersion(pinned.raw, process.version)) {
        const alreadySame = issues.some(
          (i) => i.kind === 'node_version_mismatch' && i.reason.includes(pinned.source)
        );
        if (!alreadySame) {
          issues.push({
            kind: 'node_version_mismatch',
            serverName,
            reason: `Source build pins Node ${pinned.raw} (${pinned.source}), but your PC runs Node ${process.version} — local build may fail unless you switch Node versions.`,
          });
        }
      }
    }
  }

  return summarizeIssues(issues, baseDir, serverName);
}

const SHELL_SCRIPT_CMD_RE = /(?:^|[\s"'/\\])[^\s"'`]+\.sh(?:\b|["']|$)|^\s*(?:ba)?sh\s+/i;
const SKILL_SH_REF_RE =
  /(?:^|[\s"'`(])(?:\$\{?(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|OCTO_ROOT)\}?\/|\.?\/)?([a-zA-Z0-9_.\-/]+\.sh)(?=[\s"'`),;]|$)/gm;

function countShellHookHandlers(spec: Record<string, unknown>): number {
  let count = 0;
  for (const [key, val] of Object.entries(spec)) {
    if (key === 'enabled' || !Array.isArray(val)) continue;
    for (const item of val) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { command?: unknown; hooks?: unknown };
      if (typeof obj.command === 'string' && SHELL_SCRIPT_CMD_RE.test(obj.command)) {
        count += 1;
      }
      if (Array.isArray(obj.hooks)) {
        for (const h of obj.hooks as HookHandler[]) {
          if (typeof h?.command === 'string' && SHELL_SCRIPT_CMD_RE.test(h.command)) {
            count += 1;
          }
        }
      }
    }
  }
  return count;
}

function collectSkillMarkdownPaths(pluginDir: string, includeUnconvertedSources: boolean): string[] {
  const files: string[] = [];
  const pushSkillDir = (dir: string) => {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= 200) break;
      if (!entry.isDirectory()) continue;
      const md = path.join(dir, entry.name, 'SKILL.md');
      if (fs.existsSync(md) && fs.statSync(md).isFile()) {
        files.push(md);
      }
    }
  };
  pushSkillDir(path.join(pluginDir, 'skills'));
  if (includeUnconvertedSources && files.length === 0) {
    pushSkillDir(path.join(pluginDir, '.claude', 'skills'));
    const cmdsDir = path.join(pluginDir, 'commands');
    if (fs.existsSync(cmdsDir) && fs.statSync(cmdsDir).isDirectory()) {
      for (const entry of fs.readdirSync(cmdsDir, { withFileTypes: true })) {
        if (files.length >= 200) break;
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          files.push(path.join(cmdsDir, entry.name));
        }
      }
    }
  }
  return files;
}

export function detectWindowsShellIssues(
  pluginDir: string,
  options?: {
    platform?: NodeJS.Platform;
    includeDisabledHooks?: boolean;
    includeUnconvertedSources?: boolean;
  }
): RuntimeHealthIssue[] {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32' || !pluginDir || !fs.existsSync(pluginDir)) {
    return [];
  }

  const issues: RuntimeHealthIssue[] = [];

  // 1. Check hooks.json (and unconverted Claude hooks/hooks.json during convert preview) for Unix .sh commands
  const hookFiles: string[] = [path.join(pluginDir, 'hooks.json')];
  if (options?.includeUnconvertedSources) {
    hookFiles.push(
      path.join(pluginDir, 'hooks', 'hooks.json'),
      path.join(pluginDir, '.claude-plugin', 'hooks.json')
    );
  }
  let enabledShHooks = 0;
  let disabledShHooks = 0;
  for (const hookFile of hookFiles) {
    if (!fs.existsSync(hookFile) || !fs.statSync(hookFile).isFile()) continue;
    const rawHooks = readJsonc<Record<string, unknown>>(hookFile, {});
    if (!rawHooks || typeof rawHooks !== 'object' || Array.isArray(rawHooks)) continue;
    for (const val of Object.values(rawHooks)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const spec = val as Record<string, unknown>;
      const count = countShellHookHandlers(spec);
      if (count === 0) continue;
      if (spec.enabled === false) {
        disabledShHooks += count;
      } else {
        enabledShHooks += count;
      }
    }
    break;
  }

  if (enabledShHooks > 0) {
    issues.push({
      kind: 'platform_warning',
      reason: `${enabledShHooks} enabled hook command(s) in hooks.json call Unix .sh scripts — Antigravity runs hooks via cmd /c on Windows, so these will fail natively (disable hooks.json or run under WSL/macOS/Linux).`,
    });
  } else if (options?.includeDisabledHooks && disabledShHooks > 0) {
    issues.push({
      kind: 'platform_warning',
      reason: `Hooks invoke ${disabledShHooks} Unix .sh script(s) (imported disabled) — Antigravity runs hooks via cmd /c on Windows, so .sh hooks require WSL, macOS, or Linux.`,
    });
  }

  // 2. Check skills invoking real bundled .sh scripts that exist inside pluginDir
  const skillFiles = collectSkillMarkdownPaths(pluginDir, Boolean(options?.includeUnconvertedSources));
  let matchedSkills = 0;
  let sampleScript = '';
  for (const mdPath of skillFiles) {
    let text = '';
    try {
      text = fs.readFileSync(mdPath, 'utf8');
    } catch {
      continue;
    }
    let foundExistingSh = false;
    SKILL_SH_REF_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SKILL_SH_REF_RE.exec(text)) !== null) {
      const rel = m[1].replace(/^\.\//, '');
      const candidate = path.resolve(pluginDir, rel);
      if (isInsideDir(candidate, pluginDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        foundExistingSh = true;
        if (!sampleScript) sampleScript = rel;
        break;
      }
    }
    if (foundExistingSh) {
      matchedSkills += 1;
    }
  }

  const meetsSkillThreshold =
    matchedSkills >= 2 || (matchedSkills >= 1 && skillFiles.length <= 3);
  if (meetsSkillThreshold) {
    issues.push({
      kind: 'platform_warning',
      reason: `${matchedSkills} of ${skillFiles.length} skill(s) execute bundled Unix .sh scripts (e.g. ${sampleScript}). Skills will install and list in Antigravity, but running them on native Windows may fail without WSL, macOS, or Linux.`,
    });
  }

  return issues;
}

export function checkPluginRuntimeHealth(
  pluginDir: string,
  pathCache?: Map<string, PathLookupResult | boolean>,
  platform: NodeJS.Platform = process.platform
): PluginRuntimeHealth {
  const allIssues: RuntimeHealthIssue[] = [];
  const seenReasons = new Set<string>();
  const cache = pathCache ?? new Map<string, PathLookupResult | boolean>();
  let firstUnhealthyServer: string | undefined;

  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (fs.existsSync(mcpPath) && fs.statSync(mcpPath).isFile()) {
    const mcpData = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(mcpPath, {});
    const servers =
      mcpData.mcpServers && typeof mcpData.mcpServers === 'object' && !Array.isArray(mcpData.mcpServers)
        ? mcpData.mcpServers
        : {};

    for (const [serverName, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== 'object') continue;
      if (cfg.disabled === true) continue;
      const srvHealth = checkMcpServerHealth(serverName, cfg, pluginDir, cache);
      if (srvHealth.issues.length > 0 && !firstUnhealthyServer) {
        firstUnhealthyServer = serverName;
      }
      for (const iss of srvHealth.issues) {
        const dedupeKey = `${iss.kind}:${iss.reason}`;
        if (iss.kind === 'node_version_mismatch' && seenReasons.has(dedupeKey)) {
          continue;
        }
        seenReasons.add(dedupeKey);
        allIssues.push(iss);
      }
    }
  }

  for (const winIss of detectWindowsShellIssues(pluginDir, { platform })) {
    const dedupeKey = `${winIss.kind}:${winIss.reason}`;
    if (!seenReasons.has(dedupeKey)) {
      seenReasons.add(dedupeKey);
      allIssues.push(winIss);
    }
  }

  return summarizeIssues(allIssues, pluginDir, firstUnhealthyServer);
}

function pluginUsesLocalMcpEntrypoint(pluginDir: string): boolean {
  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (!fs.existsSync(mcpPath) || !fs.statSync(mcpPath).isFile()) {
    return true;
  }
  const mcpData = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(mcpPath, {});
  const servers =
    mcpData.mcpServers && typeof mcpData.mcpServers === 'object' && !Array.isArray(mcpData.mcpServers)
      ? Object.values(mcpData.mcpServers)
      : [];
  const active = servers.filter((cfg) => cfg && typeof cfg === 'object' && cfg.disabled !== true);
  if (active.length === 0) return true;

  for (const cfg of active) {
    if ((typeof cfg.url === 'string' && cfg.url.trim()) || (typeof cfg.serverUrl === 'string' && cfg.serverUrl.trim())) {
      continue;
    }
    const rawCmd = typeof cfg.command === 'string' ? cfg.command.trim() : '';
    const args = Array.isArray(cfg.args) ? cfg.args : [];
    const tokens = [rawCmd, ...args.filter((a): a is string => typeof a === 'string')];
    for (const tok of tokens) {
      if (
        tok.includes('${PLUGIN_ROOT}') ||
        tok.includes('${CLAUDE_PLUGIN_ROOT}') ||
        tok.includes('${EXTENSION_PATH}') ||
        tok.includes('${extensionPath}')
      ) {
        return true;
      }
      const expanded = substituteRootVar(tok, pluginDir);
      if (
        (expanded.startsWith('./') || expanded.startsWith('.\\') || path.isAbsolute(expanded)) &&
        isInsideDir(path.resolve(pluginDir, expanded), pluginDir)
      ) {
        return true;
      }
    }
  }
  return false;
}

export async function detectRebuildRecommendedAfterUpdate(
  pluginDir: string,
  codeChanged: boolean
): Promise<{ rebuildRecommended: boolean; suggestedCommand?: string; reason?: string }> {
  if (!codeChanged) {
    return { rebuildRecommended: false };
  }

  if (!pluginUsesLocalMcpEntrypoint(pluginDir)) {
    return { rebuildRecommended: false };
  }

  const buildInfo = detectProjectBuildCommand(pluginDir);
  if (!buildInfo.hasBuildStep || !buildInfo.copyableCommand) {
    return { rebuildRecommended: false };
  }

  const hasGit = fs.existsSync(path.join(pluginDir, '.git'));
  const outputDirs =
    buildInfo.ecosystem === 'rust'
      ? ['target']
      : buildInfo.ecosystem === 'python'
        ? ['.venv', 'dist', 'build']
        : ['dist', 'build'];

  if (hasGit) {
    let anyOutputTracked = false;
    let anyOutputExistsUntracked = false;

    for (const outDir of outputDirs) {
      const fullOut = path.join(pluginDir, outDir);
      let tracked = false;
      try {
        const res = await runGit(['ls-files', '--', outDir], pluginDir);
        tracked = res.stdout.trim().length > 0;
      } catch {
        tracked = false;
      }
      if (tracked) {
        anyOutputTracked = true;
      } else if (fs.existsSync(fullOut)) {
        anyOutputExistsUntracked = true;
      }
    }

    // If compiled output is committed/tracked in Git (e.g. Forge), pulling already updated it.
    if (anyOutputTracked && !anyOutputExistsUntracked) {
      return { rebuildRecommended: false };
    }

    // Untracked/ignored output folder exists (stale build) OR no output is tracked in Git for a project with a build script.
    return {
      rebuildRecommended: true,
      suggestedCommand: buildInfo.copyableCommand,
      reason: anyOutputExistsUntracked
        ? 'Upstream commits were pulled; local build output (dist/build) may be stale.'
        : 'Upstream commits were pulled for a source-built plugin.',
    };
  }

  // Non-git subpath re-sync: recommend rebuild if build output wasn't included in the synced files
  const hasAnyOutput = outputDirs.some((d) => fs.existsSync(path.join(pluginDir, d)));
  if (!hasAnyOutput) {
    return {
      rebuildRecommended: true,
      suggestedCommand: buildInfo.copyableCommand,
      reason: 'Plugin was re-synced from source and requires building.',
    };
  }
  return { rebuildRecommended: false };
}

function summarizeIssues(
  issues: RuntimeHealthIssue[],
  workingDir?: string,
  preferredServerName?: string
): PluginRuntimeHealth {
  if (issues.length === 0) {
    return { status: 'healthy', issues: [] };
  }

  const hasBuildIssue = issues.some(
    (i) =>
      i.kind === 'missing_entrypoint' ||
      i.kind === 'missing_dependencies' ||
      i.kind === 'rebuild_recommended'
  );
  const hasRuntimeIssue = issues.some(
    (i) => i.kind === 'missing_runtime' || i.kind === 'node_version_mismatch'
  );
  const status: RuntimeHealthStatus = hasBuildIssue
    ? 'needs_build'
    : hasRuntimeIssue
      ? 'missing_runtime'
      : 'platform_warning';
  const suggestedCommand = issues.find((i) => i.suggestedCommand)?.suggestedCommand;
  const rebuildRecommended = issues.some((i) => i.kind === 'rebuild_recommended');
  const validWorkingDir =
    status !== 'platform_warning' &&
    workingDir &&
    fs.existsSync(workingDir) &&
    fs.statSync(workingDir).isDirectory()
      ? path.resolve(workingDir)
      : undefined;
  const prebuiltOption =
    status === 'needs_build' && validWorkingDir
      ? detectServerJsonPrebuilt(validWorkingDir, preferredServerName)
      : undefined;

  return {
    status,
    issues,
    ...(suggestedCommand ? { suggestedCommand } : {}),
    ...(validWorkingDir ? { workingDir: validWorkingDir } : {}),
    ...(rebuildRecommended ? { rebuildRecommended } : {}),
    ...(prebuiltOption ? { prebuiltOption } : {}),
  };
}
