import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  copyDirSafe,
  readJsonc,
  rmDirSafe,
  writeJsonAtomic,
  writeTextAtomic,
} from './fs-utils.js';
import {
  detectServerJsonPrebuilt,
  detectWindowsShellIssues,
  pinNpxPackageIfSelfHijack,
} from './health.js';
import { assertInsideRoot, normalizeSlug } from './paths.js';
import type {
  ConvertAction,
  ConvertOptions,
  ConvertReport,
  ForgeConvertLedger,
  HookHandler,
  HookMatcherGroup,
  HookSpec,
  McpServerConfig,
  PluginManifest,
} from './types.js';

export const FORGE_CONVERT_LEDGER = '.forge-converted.json';
const GIT_EXCLUDE_START = '# >>> forge-converted-start';
const GIT_EXCLUDE_END = '# <<< forge-converted-end';

const VALID_LOGO_EXTS = new Set(['.png', '.svg', '.jpg', '.jpeg', '.webp']);

const ALLOWED_MANIFEST_KEYS = new Set<keyof PluginManifest>([
  'name',
  'displayName',
  'description',
  'version',
  'author',
  'homepage',
  'repository',
  'logo',
  'suggestedPrompts',
  'disabled',
]);

const KNOWN_HOOK_EVENTS = new Set([
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'PreInvocation',
  'PostInvocation',
  'Stop',
  'UserPromptSubmit',
]);

const STRIPPED_FOREIGN_MCP_KEYS = new Set([
  'autoApprove',
  'alwaysAllow',
  'transportType',
  'timeout',
  'trust',
]);

export function sanitizeManifest(raw: Record<string, unknown>, fallbackName: string): PluginManifest {
  const out: PluginManifest = {};

  for (const key of ALLOWED_MANIFEST_KEYS) {
    if (!(key in raw)) continue;
    const val = raw[key];
    if (val === undefined || val === null) continue;

    if (
      key === 'name' ||
      key === 'displayName' ||
      key === 'description' ||
      key === 'version' ||
      key === 'homepage' ||
      key === 'logo'
    ) {
      if (typeof val === 'string' && val.trim()) {
        (out as Record<string, unknown>)[key] = val.trim();
      }
    } else if (key === 'disabled') {
      if (typeof val === 'boolean') {
        out.disabled = val;
      }
    } else if (key === 'suggestedPrompts') {
      if (Array.isArray(val)) {
        const cleaned = val
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
          .slice(0, 3);
        if (cleaned.length > 0) {
          out.suggestedPrompts = cleaned;
        }
      }
    } else if (key === 'author') {
      if (typeof val === 'string' && val.trim()) {
        out.author = val.trim();
      } else if (
        typeof val === 'object' &&
        val !== null &&
        typeof (val as { name?: unknown }).name === 'string'
      ) {
        const obj = val as { name: string; url?: unknown };
        const cleanAuthor: { name: string; url?: string } = { name: obj.name.trim() };
        if (typeof obj.url === 'string' && /^https:\/\//i.test(obj.url.trim())) {
          cleanAuthor.url = obj.url.trim();
        }
        if (cleanAuthor.name) {
          out.author = cleanAuthor;
        }
      }
    } else if (key === 'repository') {
      if (typeof val === 'string' && val.trim()) {
        out.repository = val.trim();
      } else if (
        typeof val === 'object' &&
        val !== null &&
        typeof (val as { url?: unknown }).url === 'string'
      ) {
        const obj = val as { type?: unknown; url: string };
        const cleanRepo: { type?: string; url: string } = { url: obj.url.trim() };
        if (typeof obj.type === 'string' && obj.type.trim()) {
          cleanRepo.type = obj.type.trim();
        }
        if (cleanRepo.url) {
          out.repository = cleanRepo;
        }
      }
    }
  }

  if (!out.name) {
    out.name = fallbackName;
  }

  return out;
}

export function parseSkillMarkdown(raw: string, fallbackName: string): {
  name: string;
  description: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return {
      name: fallbackName,
      description: '',
      body: normalized.trimStart(),
    };
  }

  const fmLines = match[1].split('\n');
  const body = match[2].replace(/^\n+/, '');

  let name = fallbackName;
  let description = '';
  let i = 0;

  while (i < fmLines.length) {
    const line = fmLines[i];
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }

    const key = keyMatch[1];
    let val = keyMatch[2].trim();

    if (val === '>' || val === '>-' || val === '|' || val === '|-') {
      const blockLines: string[] = [];
      i += 1;
      while (i < fmLines.length && (/^\s+/.test(fmLines[i]) || fmLines[i].trim() === '')) {
        blockLines.push(fmLines[i].replace(/^\s{2}/, '').trimEnd());
        i += 1;
      }
      const joined = val.startsWith('>')
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim();
      if (key === 'name' && joined) name = joined;
      if (key === 'description') description = joined;
      continue;
    }

    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }

    if (key === 'name' && val) name = val;
    if (key === 'description') description = val;
    i += 1;
  }

  return { name, description, body };
}

export function serializeSkillMarkdown(name: string, description: string, body: string): string {
  const cleanName = name.trim();
  const cleanDesc = description.trim();
  const descYaml = cleanDesc.includes('\n')
    ? `|-\n${cleanDesc
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')}`
    : JSON.stringify(cleanDesc);

  const cleanBody = body.replace(/\r\n/g, '\n').trimStart();
  return `---\nname: ${cleanName}\ndescription: ${descYaml}\n---\n\n${cleanBody}${
    cleanBody.endsWith('\n') || cleanBody.length === 0 ? '' : '\n'
  }`;
}

export function translatePluginVars<T>(val: T): T {
  if (typeof val === 'string') {
    return val
      .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, '${PLUGIN_ROOT}')
      .replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, '${PLUGIN_DATA}')
      .replace(/\$\{(?:EXTENSION_PATH|extensionPath)\}/g, '${PLUGIN_ROOT}') as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => translatePluginVars(item)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = translatePluginVars(v);
    }
    return out as T;
  }
  return val;
}

export function detectPluginFormats(pluginDir: string): string[] {
  const formats: string[] = [];
  const exists = (rel: string) => fs.existsSync(path.join(pluginDir, rel));

  if (exists('plugin.json') || exists('.antigravity-plugin/plugin.json')) {
    formats.push('Antigravity');
  }
  if (
    exists('.claude-plugin/plugin.json') ||
    exists('.claude-plugin/hooks.json') ||
    exists('.claude/skills') ||
    exists('.claude/commands') ||
    exists('CLAUDE.md') ||
    exists('.mcp.json')
  ) {
    formats.push('Claude Code');
  }
  if (
    exists('.cursor-plugin/plugin.json') ||
    exists('.cursor/rules') ||
    exists('.cursorrules')
  ) {
    formats.push('Cursor');
  }
  if (exists('.codex-plugin/plugin.json')) {
    formats.push('Codex');
  }
  if (exists('gemini-extension.json') || exists('.gemini-plugin/plugin.json')) {
    formats.push('Gemini CLI');
  }
  if (exists('.windsurfrules')) {
    formats.push('Windsurf');
  }
  if (exists('.clinerules')) {
    formats.push('Cline');
  }
  if (exists('.github/copilot-instructions.md')) {
    formats.push('GitHub Copilot');
  }
  if (exists('SKILL.md') && !exists('plugin.json')) {
    formats.push('Standalone Skill');
  }

  return formats.length > 0 ? formats : ['Generic Repository'];
}

export function convertMcpConfigObject(rawConfig: McpServerConfig): {
  config: McpServerConfig;
  changes: string[];
} {
  const changes: string[] = [];
  const translated = translatePluginVars({ ...rawConfig });
  if (JSON.stringify(translated) !== JSON.stringify(rawConfig)) {
    changes.push('Translated plugin root/data variables');
  }

  const rawType = typeof translated.type === 'string' ? translated.type.toLowerCase().trim() : '';
  if ('type' in translated) {
    delete translated.type;
    changes.push(rawType ? `Removed "${rawType}" transport type field` : 'Removed unsupported key "type"');
  }

  for (const key of STRIPPED_FOREIGN_MCP_KEYS) {
    if (key in translated) {
      delete translated[key];
      changes.push(`Removed unsupported key "${key}"`);
    }
  }

  if (typeof translated.httpUrl === 'string' && translated.httpUrl.trim()) {
    if (!translated.url && !translated.serverUrl) {
      translated.url = translated.httpUrl.trim();
      changes.push('Normalized Gemini CLI httpUrl to url');
    } else {
      changes.push('Removed redundant httpUrl key');
    }
    delete translated.httpUrl;
  } else if ('httpUrl' in translated) {
    delete translated.httpUrl;
    changes.push('Removed empty httpUrl key');
  }

  const effectiveUrl = (
    typeof translated.url === 'string' && translated.url.trim()
      ? translated.url
      : typeof translated.serverUrl === 'string' && translated.serverUrl.trim()
        ? translated.serverUrl
        : ''
  ).trim();
  const isSse = Boolean(effectiveUrl && (rawType === 'sse' || /\/sse(\?|$|#)/i.test(effectiveUrl)));

  if (isSse && effectiveUrl) {
    const args: string[] = ['-y', 'mcp-remote', effectiveUrl];
    if (translated.headers && typeof translated.headers === 'object' && !Array.isArray(translated.headers)) {
      for (const [hk, hv] of Object.entries(translated.headers)) {
        args.push('--header', `${hk}: ${String(hv)}`);
      }
    }
    const bridged: McpServerConfig = {
      command: 'npx',
      args,
      ...(translated.env && typeof translated.env === 'object' ? { env: translated.env } : {}),
      ...(typeof translated.disabled === 'boolean' ? { disabled: translated.disabled } : {}),
    };
    changes.push(`Converted legacy SSE endpoint (${effectiveUrl}) to npx mcp-remote stdio bridge`);
    return { config: bridged, changes };
  }

  // Antigravity expands ${PLUGIN_ROOT} in "args", "env", and "cwd", NOT in "command".
  if (typeof translated.command === 'string') {
    const cmdMatch = translated.command.trim().match(/^\$\{PLUGIN_ROOT\}[\\/](.+)$/);
    if (cmdMatch) {
      translated.command = `./${cmdMatch[1].replace(/\\/g, '/')}`;
      if (typeof translated.cwd !== 'string' || !translated.cwd.trim()) {
        translated.cwd = '${PLUGIN_ROOT}';
      }
      changes.push('Moved ${PLUGIN_ROOT} out of command into cwd (Antigravity expands variables in args/env/cwd, not command)');
    }
  }

  return { config: translated, changes };
}

export function translateClaudeMatcher(
  matcher: string,
  changes: string[]
): { matcher: string; rewritten: boolean } {
  // Antigravity hooks match on lowercased tool/step names (CORTEX_STEP_TYPE_* stripped per hooks.md,
  // e.g. view_file / write_to_file / replace_file_content / multi_replace_file_content / find_by_name /
  // grep_search / read_url_content / run_command / search_web, plus Antigravity 2.0 native tool names
  // read_file / write_file / edit_file / ask_question).
  const mapping: Array<[RegExp, string]> = [
    [/\bBash\b/g, 'run_command'],
    [/\bRead\b/g, 'view_file|read_file'],
    [/\bWrite\b/g, 'write_to_file|write_file'],
    [/\bEdit\b/g, 'replace_file_content|edit_file'],
    [/\bMultiEdit\b/g, 'multi_replace_file_content|edit_file'],
    [/\bGlob\b/g, 'find_by_name'],
    [/\bGrep\b/g, 'grep_search'],
    [/\bWebSearch\b/g, 'search_web'],
    [/\bWebFetch\b/g, 'read_url_content'],
    [/\bAskUserQuestion\b/g, 'ask_question'],
  ];

  const hasComplexRegex = /[()[\]^$]/.test(matcher);
  let next = matcher;
  for (const [pattern, replacement] of mapping) {
    if (pattern.test(next)) {
      const safeReplacement =
        hasComplexRegex && replacement.includes('|') ? `(?:${replacement})` : replacement;
      next = next.replace(pattern, safeReplacement);
    }
  }
  if (next.includes('|') && !hasComplexRegex) {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const part of next.split('|')) {
      if (part && !seen.has(part)) {
        seen.add(part);
        deduped.push(part);
      }
    }
    next = deduped.join('|');
  }
  const rewritten = next !== matcher;
  if (rewritten) {
    changes.push(`Translated hook matcher "${matcher}" -> "${next}"`);
  }
  return { matcher: next, rewritten };
}

function normalizeHookCommand(
  rawCmd: string,
  changes: string[]
): { command: string; rewritten: boolean } {
  const trimmed = rawCmd.trim();
  const next = trimmed
    .replace(/\$\{(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|EXTENSION_PATH|extensionPath)\}[\\/]/g, './')
    .replace(/\$\{(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|EXTENSION_PATH|extensionPath)\}/g, '.')
    .replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, '$PLUGIN_DATA')
    .replace(/process\.env\.CLAUDE_PLUGIN_ROOT\b/g, '(process.env.PLUGIN_ROOT || process.cwd())');
  const rewritten = next !== trimmed;
  if (rewritten) {
    const msg = 'Rewrote plugin root/data tokens in hook command to relative ./ paths / $PLUGIN_DATA';
    if (!changes.includes(msg)) {
      changes.push(msg);
    }
  }
  return { command: next, rewritten };
}

function normalizeHookHandlers(
  rawHandlers: unknown,
  changes: string[]
): { handlers: HookHandler[]; rewritten: boolean } {
  if (!Array.isArray(rawHandlers)) return { handlers: [], rewritten: false };
  const out: HookHandler[] = [];
  let anyRewritten = false;
  for (const item of rawHandlers) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.command !== 'string' || !obj.command.trim()) continue;
    const cmdRes = normalizeHookCommand(obj.command, changes);
    if (cmdRes.rewritten) anyRewritten = true;
    const h: HookHandler = {
      type: 'command',
      command: cmdRes.command,
    };
    if (typeof obj.timeout === 'number' && Number.isFinite(obj.timeout) && obj.timeout > 0) {
      h.timeout = Math.round(obj.timeout);
    }
    out.push(h);
  }
  return { handlers: out, rewritten: anyRewritten };
}

function convertEventMapToHookSpec(
  rawSpec: Record<string, unknown>,
  changes: string[],
  isForeignStructure: boolean
): { spec: HookSpec; convertedForeign: boolean } {
  const spec: HookSpec = {};
  let convertedForeign = isForeignStructure;
  if (typeof rawSpec.enabled === 'boolean') {
    spec.enabled = rawSpec.enabled;
  }

  const appendFlat = (
    targetEvt: 'SessionStart' | 'PreInvocation' | 'PostInvocation' | 'Stop',
    rawVal: unknown
  ) => {
    if (!Array.isArray(rawVal)) return;
    const collected: HookHandler[] = [];
    for (const item of rawVal) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (Array.isArray(obj.hooks)) {
        convertedForeign = true;
        const norm = normalizeHookHandlers(obj.hooks, changes);
        if (norm.rewritten) convertedForeign = true;
        collected.push(...norm.handlers);
      } else if (typeof obj.command === 'string') {
        const norm = normalizeHookHandlers([obj], changes);
        if (norm.rewritten) convertedForeign = true;
        collected.push(...norm.handlers);
      }
    }
    if (collected.length > 0) {
      spec[targetEvt] = [...(spec[targetEvt] || []), ...collected];
    }
  };

  appendFlat('SessionStart', rawSpec.SessionStart);
  appendFlat('PreInvocation', rawSpec.PreInvocation);
  if (rawSpec.UserPromptSubmit) {
    convertedForeign = true;
    appendFlat('PreInvocation', rawSpec.UserPromptSubmit);
    changes.push('Mapped UserPromptSubmit -> PreInvocation');
  }
  appendFlat('PostInvocation', rawSpec.PostInvocation);
  appendFlat('Stop', rawSpec.Stop);

  for (const evt of ['PreToolUse', 'PostToolUse'] as const) {
    const rawGroups = rawSpec[evt];
    if (!Array.isArray(rawGroups)) continue;
    const groups: HookMatcherGroup[] = [];
    for (const grp of rawGroups) {
      if (!grp || typeof grp !== 'object') continue;
      const gObj = grp as Record<string, unknown>;
      const rawMatcher = typeof gObj.matcher === 'string' ? gObj.matcher : '*';
      const mRes = translateClaudeMatcher(rawMatcher, changes);
      if (mRes.rewritten) convertedForeign = true;
      const hRes = Array.isArray(gObj.hooks)
        ? normalizeHookHandlers(gObj.hooks, changes)
        : typeof gObj.command === 'string'
          ? normalizeHookHandlers([gObj], changes)
          : { handlers: [], rewritten: false };
      if (hRes.rewritten) convertedForeign = true;
      if (hRes.handlers.length > 0) {
        groups.push({ matcher: mRes.matcher, hooks: hRes.handlers });
      }
    }
    if (groups.length > 0) {
      spec[evt] = groups;
    }
  }

  if (convertedForeign) {
    spec.enabled = false;
  }

  return { spec, convertedForeign };
}

export function convertHooksObject(
  rawHooks: unknown,
  defaultHookName: string
): { hooks: Record<string, HookSpec>; changes: string[] } {
  const changes: string[] = [];
  if (!rawHooks || typeof rawHooks !== 'object' || Array.isArray(rawHooks)) {
    return { hooks: {}, changes };
  }

  const obj = rawHooks as Record<string, unknown>;
  const disabledWarning =
    'Imported disabled ("enabled": false) until hook scripts are verified against Antigravity\'s hook stdin/stdout JSON protocol';

  // Case 1: Claude wrapper { hooks: { PreToolUse: [...], ... } }
  if (obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)) {
    const inner = obj.hooks as Record<string, unknown>;
    const hasEventKey = Object.keys(inner).some((k) => KNOWN_HOOK_EVENTS.has(k));
    if (hasEventKey) {
      changes.push(`Wrapped top-level "hooks" object under "${defaultHookName}"`);
      const { spec } = convertEventMapToHookSpec(inner, changes, true);
      changes.push(disabledWarning);
      return {
        hooks: { [defaultHookName]: spec },
        changes,
      };
    }
  }

  // Case 2: Bare top-level event keys { PreToolUse: [...], ... }
  const topKeys = Object.keys(obj);
  if (topKeys.some((k) => KNOWN_HOOK_EVENTS.has(k))) {
    changes.push(`Wrapped bare hook events under "${defaultHookName}"`);
    const { spec } = convertEventMapToHookSpec(obj, changes, true);
    changes.push(disabledWarning);
    return {
      hooks: { [defaultHookName]: spec },
      changes,
    };
  }

  // Case 3: Already keyed by hook name
  const out: Record<string, HookSpec> = {};
  let anyForeignConverted = false;
  for (const [hookName, rawSpec] of Object.entries(obj)) {
    if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) continue;
    const { spec, convertedForeign } = convertEventMapToHookSpec(
      rawSpec as Record<string, unknown>,
      changes,
      false
    );
    if (convertedForeign) anyForeignConverted = true;
    out[normalizeSlug(hookName)] = spec;
  }
  if (anyForeignConverted) {
    changes.push(disabledWarning);
  }
  return { hooks: out, changes };
}

export function normalizeMarkdownForAntigravity(text: string): {
  text: string;
  replacements: number;
  details: string[];
} {
  const urls: string[] = [];
  const masked = text.replace(/https?:\/\/[^\s"'`)>\]]+/gi, (match) => {
    const token = `__FORGE_URL_${urls.length}__`;
    urls.push(match);
    return token;
  });

  const rules: Array<[RegExp, string, string]> = [
    [/~\/\.claude\/skills\//g, '~/.gemini/config/skills/', '~/.claude/skills/ -> ~/.gemini/config/skills/'],
    [/~\/\.claude\/plugins\//g, '~/.gemini/config/plugins/', '~/.claude/plugins/ -> ~/.gemini/config/plugins/'],
    [/~\/\.claude\//g, '~/.gemini/config/', '~/.claude/ -> ~/.gemini/config/'],
    [/\.claude\/skills\//g, '.agents/skills/', '.claude/skills/ -> .agents/skills/'],
    [/\.cursor\/rules\//g, '.agents/rules/', '.cursor/rules/ -> .agents/rules/'],
    [/\.cursorrules\b/g, 'AGENTS.md', '.cursorrules -> AGENTS.md'],
    [/\bCLAUDE\.md\b/g, 'AGENTS.md', 'CLAUDE.md -> AGENTS.md'],
    [/`AskUserQuestion`/g, '`ask_question`', '`AskUserQuestion` -> `ask_question`'],
    [/`WebSearch`/g, '`search_web`', '`WebSearch` -> `search_web`'],
  ];

  let next = masked;
  let replacements = 0;
  const details: string[] = [];

  for (const [regex, replacement, label] of rules) {
    const matches = next.match(regex);
    if (matches && matches.length > 0) {
      replacements += matches.length;
      details.push(`${label} (${matches.length}x)`);
      next = next.replace(regex, replacement);
    }
  }

  const restored = next.replace(/__FORGE_URL_(\d+)__/g, (_m, idx) => urls[Number(idx)] ?? '');
  return { text: restored, replacements, details };
}

function listSkillDirsWithMarkdown(containerDir: string): Array<{ name: string; fullPath: string }> {
  if (!fs.existsSync(containerDir) || !fs.statSync(containerDir).isDirectory()) {
    return [];
  }
  const out: Array<{ name: string; fullPath: string }> = [];
  for (const entry of fs.readdirSync(containerDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(containerDir, entry.name);
    if (fs.existsSync(path.join(candidate, 'SKILL.md'))) {
      out.push({ name: entry.name, fullPath: candidate });
    }
  }
  return out;
}

function extractLogoFromManifests(
  pluginDir: string,
  manifests: Array<Record<string, unknown>>
): string | undefined {
  for (const raw of manifests) {
    const iface =
      raw.interface && typeof raw.interface === 'object'
        ? (raw.interface as Record<string, unknown>)
        : undefined;
    const candidates = [raw.logo, raw.icon, iface?.logo, iface?.composerIcon];
    for (const c of candidates) {
      if (typeof c !== 'string' || !c.trim()) continue;
      const rel = c.trim().replace(/^\.[\\/]/, '').replace(/\\/g, '/');
      const ext = path.extname(rel).toLowerCase();
      if (!VALID_LOGO_EXTS.has(ext)) continue;
      try {
        const resolved = assertInsideRoot(path.join(pluginDir, rel), pluginDir);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          return rel;
        }
      } catch {
        // skip invalid or escaping logo path
      }
    }
  }
  return undefined;
}

function collectThirdPartyManifests(pluginDir: string): {
  manifests: Array<Record<string, unknown>>;
  sources: string[];
  skillPaths: string[];
  hookPaths: string[];
  geminiContextFile?: string;
} {
  const manifestRelPaths = [
    '.antigravity-plugin/plugin.json',
    '.gemini-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
    '.codex-plugin/plugin.json',
    'gemini-extension.json',
  ];

  const manifests: Array<Record<string, unknown>> = [];
  const sources: string[] = [];
  const skillPaths: string[] = [];
  const hookPaths: string[] = [];
  let geminiContextFile: string | undefined;

  for (const rel of manifestRelPaths) {
    const full = path.join(pluginDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const raw = readJsonc<Record<string, unknown>>(full, {});
    manifests.push(raw);
    sources.push(rel);

    if (typeof raw.skills === 'string' && raw.skills.trim()) {
      skillPaths.push(raw.skills.trim());
    } else if (Array.isArray(raw.skills)) {
      for (const s of raw.skills) {
        if (typeof s === 'string' && s.trim()) skillPaths.push(s.trim());
      }
    }

    if (typeof raw.hooks === 'string' && raw.hooks.trim()) {
      hookPaths.push(raw.hooks.trim());
    } else if (Array.isArray(raw.hooks)) {
      for (const h of raw.hooks) {
        if (typeof h === 'string' && h.trim()) hookPaths.push(h.trim());
      }
    }

    if (rel === 'gemini-extension.json') {
      geminiContextFile =
        typeof raw.contextFileName === 'string' && raw.contextFileName.trim()
          ? raw.contextFileName.trim()
          : 'GEMINI.md';
    }
  }

  return { manifests, sources, skillPaths, hookPaths, geminiContextFile };
}

function cleanRepositoryValue(rawRepo: unknown): PluginManifest['repository'] | undefined {
  const stripGitPrefix = (u: string): string => {
    const trimmed = u.trim();
    if (/^git\+https?:\/\//i.test(trimmed)) return trimmed.slice(4);
    return trimmed;
  };
  if (typeof rawRepo === 'string' && rawRepo.trim()) {
    const url = stripGitPrefix(rawRepo);
    return /^https?:\/\//i.test(url) ? url : undefined;
  }
  if (rawRepo && typeof rawRepo === 'object' && !Array.isArray(rawRepo)) {
    const obj = rawRepo as { type?: unknown; url?: unknown };
    if (typeof obj.url === 'string' && obj.url.trim()) {
      const url = stripGitPrefix(obj.url);
      if (/^https?:\/\//i.test(url)) {
        return typeof obj.type === 'string' && obj.type.trim()
          ? { type: obj.type.trim(), url }
          : url;
      }
    }
  }
  return undefined;
}

function cleanAuthorValue(rawAuthor: unknown): PluginManifest['author'] | undefined {
  if (typeof rawAuthor === 'string' && rawAuthor.trim()) {
    return rawAuthor.trim();
  }
  if (rawAuthor && typeof rawAuthor === 'object' && !Array.isArray(rawAuthor)) {
    const obj = rawAuthor as { name?: unknown; url?: unknown };
    if (typeof obj.name === 'string' && obj.name.trim()) {
      const clean: { name: string; url?: string } = { name: obj.name.trim() };
      if (typeof obj.url === 'string' && /^https:\/\//i.test(obj.url.trim())) {
        clean.url = obj.url.trim();
      }
      return clean;
    }
  }
  return undefined;
}

function applyManifestExtras(
  target: PluginManifest,
  pluginDir: string,
  manifests: Array<Record<string, unknown>>,
  repoUrl?: string
): PluginManifest {
  const out = { ...target };

  const pkgPath = path.join(pluginDir, 'package.json');
  const pkgFallback =
    fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()
      ? readJsonc<Record<string, unknown>>(pkgPath, {})
      : null;
  const metadataSources = pkgFallback ? [...manifests, pkgFallback] : manifests;

  for (const raw of metadataSources) {
    const iface =
      raw.interface && typeof raw.interface === 'object'
        ? (raw.interface as Record<string, unknown>)
        : undefined;

    if (!out.displayName && typeof raw.displayName === 'string' && raw.displayName.trim()) {
      out.displayName = raw.displayName.trim();
    }
    if (!out.displayName && typeof iface?.displayName === 'string' && iface.displayName.trim()) {
      out.displayName = iface.displayName.trim();
    }
    if (!out.description && typeof raw.description === 'string' && raw.description.trim()) {
      out.description = raw.description.trim();
    }
    if (!out.version && typeof raw.version === 'string' && raw.version.trim()) {
      out.version = raw.version.trim();
    }
    if (!out.author) {
      const author = cleanAuthorValue(raw.author);
      if (author) out.author = author;
    }
    if (!out.homepage && typeof raw.homepage === 'string' && /^https:\/\//i.test(raw.homepage.trim())) {
      out.homepage = raw.homepage.trim();
    }
    if (!out.repository) {
      const repo = cleanRepositoryValue(raw.repository);
      if (repo) out.repository = repo;
    }
    if (
      (!out.suggestedPrompts || out.suggestedPrompts.length === 0) &&
      Array.isArray(iface?.defaultPrompt)
    ) {
      const prompts = iface.defaultPrompt
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
        .slice(0, 3);
      if (prompts.length > 0) {
        out.suggestedPrompts = prompts;
      }
    }
  }

  if (!out.repository && repoUrl) {
    out.repository = repoUrl;
  }

  if (!out.logo) {
    const logo = extractLogoFromManifests(pluginDir, manifests);
    if (logo) {
      out.logo = logo;
    }
  }

  return out;
}

function parseGeminiTomlCommand(raw: string): { description: string; prompt: string } {
  const normalized = raw.replace(/\r\n/g, '\n');

  const extractTomlField = (key: string): string => {
    const tripleDouble = normalized.match(new RegExp(`^\\s*${key}\\s*=\\s*"""([\\s\\S]*?)"""`, 'm'));
    if (tripleDouble) return tripleDouble[1].replace(/^\n/, '').trim();

    const tripleSingle = normalized.match(new RegExp(`^\\s*${key}\\s*=\\s*'''([\\s\\S]*?)'''`, 'm'));
    if (tripleSingle) return tripleSingle[1].replace(/^\n/, '').trim();

    const singleLineDouble = normalized.match(new RegExp(`^\\s*${key}\\s*=\\s*("([^"\\\\]|\\\\.)*")`, 'm'));
    if (singleLineDouble) {
      try {
        const parsed = JSON.parse(singleLineDouble[1]);
        if (typeof parsed === 'string') return parsed.trim();
      } catch {
        return singleLineDouble[1].slice(1, -1).trim();
      }
    }

    const singleLineSingle = normalized.match(new RegExp(`^\\s*${key}\\s*=\\s*'([^']*)'`, 'm'));
    if (singleLineSingle) return singleLineSingle[1].trim();

    return '';
  };

  return {
    description: extractTomlField('description'),
    prompt: extractTomlField('prompt'),
  };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // fall through to simple unquote
    }
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function splitOutsideBraces(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '{') {
      depth += 1;
      current += ch;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts;
}

function expandSimpleBraces(pattern: string, maxResults = 64): string[] {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match || match.index === undefined) {
    return [pattern];
  }
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const alts = match[1].split(',').map((s) => s.trim()).filter(Boolean);
  if (alts.length === 0) {
    return [pattern];
  }
  const out: string[] = [];
  for (const alt of alts) {
    for (const expanded of expandSimpleBraces(`${prefix}${alt}${suffix}`, maxResults)) {
      out.push(expanded);
      if (out.length >= maxResults) return out;
    }
  }
  return out;
}

function normalizeCursorGlobs(rawGlobs: string[]): string {
  const expandedAll: string[] = [];
  const seen = new Set<string>();

  for (const rawItem of rawGlobs) {
    const cleanedItem = unquoteYamlScalar(rawItem);
    if (!cleanedItem) continue;
    for (const part of splitOutsideBraces(cleanedItem)) {
      const token = unquoteYamlScalar(part).replace(/\\/g, '/').trim();
      if (!token) continue;
      for (const expanded of expandSimpleBraces(token)) {
        let finalGlob = expanded.trim();
        if (!finalGlob) continue;
        const hadDotSlash = finalGlob.startsWith('./');
        if (hadDotSlash) {
          finalGlob = finalGlob.slice(2);
        }
        if (
          finalGlob &&
          !finalGlob.startsWith('**/') &&
          !finalGlob.startsWith('/') &&
          (hadDotSlash || finalGlob.includes('/'))
        ) {
          finalGlob = `**/${finalGlob}`;
        }
        if (finalGlob && !seen.has(finalGlob)) {
          seen.add(finalGlob);
          expandedAll.push(finalGlob);
        }
      }
    }
  }

  return expandedAll.join(', ');
}

function formatYamlStringValue(val: string): string {
  const clean = val.trim();
  if (clean.includes('\n')) {
    return `|-\n${clean
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n')}`;
  }
  return JSON.stringify(clean);
}

export function translateCursorMdcRule(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return `---\ntrigger: manual\n---\n\n${normalized.trimStart()}`;
  }

  const fmLines = match[1].split('\n');
  const body = match[2].replace(/^\n+/, '');

  let alwaysApply = false;
  let description = '';
  const rawGlobs: string[] = [];
  let i = 0;

  while (i < fmLines.length) {
    const line = fmLines[i];
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }

    const key = keyMatch[1];
    const rawVal = keyMatch[2].trim();

    if (key === 'description' && (rawVal === '>' || rawVal === '>-' || rawVal === '|' || rawVal === '|-')) {
      const blockLines: string[] = [];
      i += 1;
      while (i < fmLines.length && (/^\s+/.test(fmLines[i]) || fmLines[i].trim() === '')) {
        blockLines.push(fmLines[i].replace(/^\s{2}/, '').trimEnd());
        i += 1;
      }
      description = rawVal.startsWith('>')
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim();
      continue;
    }

    if (key === 'globs') {
      if (!rawVal) {
        i += 1;
        while (i < fmLines.length && (/^\s*-\s+/.test(fmLines[i]) || /^\s*$/.test(fmLines[i]))) {
          const itemMatch = fmLines[i].match(/^\s*-\s+(.*)$/);
          if (itemMatch && itemMatch[1].trim()) {
            rawGlobs.push(itemMatch[1].trim());
          }
          i += 1;
        }
        continue;
      }
      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1).trim();
        if (inner) {
          rawGlobs.push(...splitOutsideBraces(inner));
        }
      } else {
        rawGlobs.push(rawVal);
      }
      i += 1;
      continue;
    }

    if (key === 'alwaysApply') {
      alwaysApply = unquoteYamlScalar(rawVal).toLowerCase() === 'true';
    } else if (key === 'description') {
      description = unquoteYamlScalar(rawVal);
    }
    i += 1;
  }

  const normalizedGlobs = normalizeCursorGlobs(rawGlobs);
  const cleanDesc = description.trim();
  const outFm: string[] = [];

  if (alwaysApply) {
    outFm.push('trigger: always_on');
    if (cleanDesc) {
      outFm.push(`description: ${formatYamlStringValue(cleanDesc)}`);
    }
  } else if (normalizedGlobs) {
    outFm.push('trigger: glob');
    outFm.push(`globs: ${JSON.stringify(normalizedGlobs)}`);
    if (cleanDesc) {
      outFm.push(`description: ${formatYamlStringValue(cleanDesc)}`);
    }
  } else if (cleanDesc) {
    outFm.push('trigger: model_decision');
    outFm.push(`description: ${formatYamlStringValue(cleanDesc)}`);
  } else {
    outFm.push('trigger: manual');
  }

  const trailing = body.endsWith('\n') || body.length === 0 ? '' : '\n';
  return `---\n${outFm.join('\n')}\n---\n\n${body}${trailing}`;
}

function hasValidAntigravityRuleTrigger(content: string): boolean {
  const normalized = content.replace(/\r\n/g, '\n');
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!fmMatch) return false;
  return /^\s*trigger:\s*['"]?(always_on|model_decision|glob|manual)['"]?\s*$/m.test(fmMatch[1]);
}

function ensureAlwaysOnRuleFrontmatter(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---(\n[\s\S]*)?$/);
  if (fmMatch) {
    if (hasValidAntigravityRuleTrigger(normalized)) {
      return normalized;
    }
    const rest = fmMatch[2] ?? '\n';
    return `---\ntrigger: always_on\n${fmMatch[1]}\n---${rest}`;
  }
  return `---\ntrigger: always_on\n---\n\n${normalized.trimStart()}`;
}

function collectCommandFilesRecursive(
  baseDir: string,
  relPrefix = '',
  depth = 0
): Array<{ fullPath: string; relPath: string; slug: string; isMd: boolean; isToml: boolean }> {
  if (depth > 3 || !fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
    return [];
  }
  const out: Array<{ fullPath: string; relPath: string; slug: string; isMd: boolean; isToml: boolean }> = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const fullPath = path.join(baseDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectCommandFilesRecursive(fullPath, relPath, depth + 1));
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    const isMd = lower.endsWith('.md');
    const isToml = lower.endsWith('.toml');
    if (!isMd && !isToml) continue;
    const withoutExt = relPath.replace(/\.(md|toml)$/i, '');
    const slug = normalizeSlug(withoutExt.replace(/[\\/]+/g, '-'));
    out.push({ fullPath, relPath, slug, isMd, isToml });
  }
  return out;
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function isCoveredByCreated(relPath: string, createdSet: Set<string>): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (createdSet.has(norm)) return true;
  for (const created of createdSet) {
    const clean = created.replace(/\/+$/, '');
    if (norm.startsWith(`${clean}/`)) {
      return true;
    }
  }
  return false;
}

export function readConvertLedger(pluginDir: string): ForgeConvertLedger | null {
  const ledgerPath = path.join(pluginDir, FORGE_CONVERT_LEDGER);
  if (!fs.existsSync(ledgerPath) || !fs.statSync(ledgerPath).isFile()) {
    return null;
  }
  const raw = readJsonc<Partial<ForgeConvertLedger> & { generatedPaths?: unknown }>(ledgerPath, {});
  if (raw.version !== 1) {
    return null;
  }
  const rawCreated = Array.isArray(raw.createdFiles)
    ? raw.createdFiles
    : Array.isArray(raw.generatedPaths)
      ? raw.generatedPaths
      : null;
  if (!rawCreated) {
    return null;
  }
  const modifiedFiles: Record<string, string> = {};
  if (raw.modifiedFiles && typeof raw.modifiedFiles === 'object' && !Array.isArray(raw.modifiedFiles)) {
    for (const [k, v] of Object.entries(raw.modifiedFiles)) {
      if (typeof v === 'string' && v.trim()) {
        modifiedFiles[k.replace(/\\/g, '/').replace(/^\/+/, '')] = v.trim();
      }
    }
  }
  const preservedExcludedPaths = Array.isArray(raw.preservedExcludedPaths)
    ? raw.preservedExcludedPaths
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''))
    : [];
  return {
    version: 1,
    convertedAt: typeof raw.convertedAt === 'string' ? raw.convertedAt : '',
    options: raw.options && typeof raw.options === 'object' ? raw.options : {},
    ...(typeof raw.repoUrl === 'string' ? { repoUrl: raw.repoUrl } : {}),
    createdFiles: rawCreated
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')),
    modifiedFiles,
    ...(preservedExcludedPaths.length > 0 ? { preservedExcludedPaths } : {}),
  };
}

export function syncGitInfoExclude(pluginDir: string, relPaths: string[]): void {
  const gitDir = path.join(pluginDir, '.git');
  if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) {
    return;
  }
  const infoDir = path.join(gitDir, 'info');
  fs.mkdirSync(infoDir, { recursive: true });
  const excludePath = path.join(infoDir, 'exclude');
  const existing = fs.existsSync(excludePath)
    ? fs.readFileSync(excludePath, 'utf8').replace(/\r\n/g, '\n')
    : '';

  const blockRegex = new RegExp(
    `\\n?${GIT_EXCLUDE_START}[\\s\\S]*?${GIT_EXCLUDE_END}\\n?`,
    'g'
  );
  const stripped = existing.replace(blockRegex, '\n').trimEnd();

  const normalized = [...new Set(relPaths.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')).filter(Boolean))].sort();
  let nextContent = stripped;
  if (normalized.length > 0) {
    const block = [
      GIT_EXCLUDE_START,
      ...normalized.map((p) => `/${p}`),
      GIT_EXCLUDE_END,
    ].join('\n');
    nextContent = stripped ? `${stripped}\n\n${block}\n` : `${block}\n`;
  } else if (nextContent) {
    nextContent = `${nextContent}\n`;
  }

  writeTextAtomic(excludePath, nextContent);
}

export function removeLedgerCreatedFiles(pluginDir: string, ledger: ForgeConvertLedger): void {
  for (const rel of ledger.createdFiles) {
    let targetPath: string;
    try {
      targetPath = assertInsideRoot(path.join(pluginDir, rel), pluginDir);
    } catch {
      continue;
    }
    if (!fs.existsSync(targetPath)) continue;
    if (fs.statSync(targetPath).isDirectory()) {
      rmDirSafe(targetPath);
    } else {
      fs.rmSync(targetPath, { force: true });
    }
  }

  for (const parentRel of ['skills', 'rules']) {
    const parentDir = path.join(pluginDir, parentRel);
    if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
      if (fs.readdirSync(parentDir).length === 0) {
        fs.rmdirSync(parentDir);
      }
    }
  }

  const ledgerPath = path.join(pluginDir, FORGE_CONVERT_LEDGER);
  if (fs.existsSync(ledgerPath)) {
    fs.rmSync(ledgerPath, { force: true });
  }
  syncGitInfoExclude(pluginDir, ledger.preservedExcludedPaths || []);
}

export function recordPreservedExcludedPathsInLedger(
  pluginDir: string,
  relPaths: string[]
): void {
  if (relPaths.length === 0) return;
  const hasGit = fs.existsSync(path.join(pluginDir, '.git'));
  const existing = readConvertLedger(pluginDir);
  const preserved = new Set<string>(existing?.preservedExcludedPaths || []);
  for (const rel of relPaths) {
    const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean) preserved.add(clean);
  }
  const createdFiles = existing?.createdFiles || [];
  const nextLedger: ForgeConvertLedger = {
    version: 1,
    convertedAt: existing?.convertedAt || new Date().toISOString(),
    options: existing?.options || { dryRun: false },
    ...(existing?.repoUrl ? { repoUrl: existing.repoUrl } : {}),
    createdFiles,
    modifiedFiles: existing?.modifiedFiles || {},
    preservedExcludedPaths: [...preserved].sort(),
  };
  writeJsonAtomic(path.join(pluginDir, FORGE_CONVERT_LEDGER), nextLedger);
  if (hasGit) {
    syncGitInfoExclude(pluginDir, [
      FORGE_CONVERT_LEDGER,
      ...createdFiles,
      ...nextLedger.preservedExcludedPaths!,
    ]);
  }
}

export function recordPrebuiltMcpInLedger(
  pluginDir: string,
  existedBefore: boolean,
  mcpPath: string
): void {
  const hasGit = fs.existsSync(path.join(pluginDir, '.git'));
  const existing = readConvertLedger(pluginDir);
  const createdFiles = new Set<string>(existing?.createdFiles || []);
  const modifiedFiles: Record<string, string> = { ...(existing?.modifiedFiles || {}) };

  if (!existedBefore) {
    createdFiles.add('mcp_config.json');
    delete modifiedFiles['mcp_config.json'];
  } else if (!isCoveredByCreated('mcp_config.json', createdFiles)) {
    modifiedFiles['mcp_config.json'] = sha256File(mcpPath);
  }

  const nextLedger: ForgeConvertLedger = {
    version: 1,
    convertedAt: new Date().toISOString(),
    options: {
      ...(existing?.options || {}),
      preferPrebuiltMcp: true,
      dryRun: false,
    },
    ...(existing?.repoUrl ? { repoUrl: existing.repoUrl } : {}),
    createdFiles: [...createdFiles].sort(),
    modifiedFiles,
    ...(existing?.preservedExcludedPaths && existing.preservedExcludedPaths.length > 0
      ? { preservedExcludedPaths: existing.preservedExcludedPaths }
      : {}),
  };

  writeJsonAtomic(path.join(pluginDir, FORGE_CONVERT_LEDGER), nextLedger);
  if (hasGit) {
    syncGitInfoExclude(pluginDir, [
      FORGE_CONVERT_LEDGER,
      ...nextLedger.createdFiles,
      ...(nextLedger.preservedExcludedPaths || []),
    ]);
  }
}

export function syncMcpLedgerHash(pluginDir: string, mcpPath: string): void {
  const existing = readConvertLedger(pluginDir);
  if (!existing || !fs.existsSync(mcpPath) || !fs.statSync(mcpPath).isFile()) {
    return;
  }
  const createdSet = new Set<string>(existing.createdFiles);
  if (isCoveredByCreated('mcp_config.json', createdSet)) {
    return;
  }
  if (!('mcp_config.json' in existing.modifiedFiles)) {
    return;
  }
  const nextLedger: ForgeConvertLedger = {
    ...existing,
    modifiedFiles: {
      ...existing.modifiedFiles,
      'mcp_config.json': sha256File(mcpPath),
    },
  };
  writeJsonAtomic(path.join(pluginDir, FORGE_CONVERT_LEDGER), nextLedger);
}

export function convertPluginForAntigravity(
  pluginDir: string,
  fallbackSlug: string,
  options: ConvertOptions = {},
  repoUrl?: string
): ConvertReport {
  const opts = {
    convertManifest: options.convertManifest !== false,
    convertSkills: options.convertSkills !== false,
    convertCommands: options.convertCommands !== false,
    convertMcp: options.convertMcp !== false,
    convertRules: options.convertRules !== false,
    convertHooks: options.convertHooks !== false,
    rewriteAgentRefs: Boolean(options.rewriteAgentRefs),
    overwriteStaged: Boolean(options.overwriteStaged),
    preferPrebuiltMcp: Boolean(options.preferPrebuiltMcp),
    dryRun: Boolean(options.dryRun),
  };

  const detectedFormats = detectPluginFormats(pluginDir);
  const actions: ConvertAction[] = [];
  const plannedMarkdownTargets = new Map<string, string>();
  const hasGit = fs.existsSync(path.join(pluginDir, '.git'));
  const existingLedger = readConvertLedger(pluginDir);
  const createdFiles = new Set<string>(existingLedger?.createdFiles || []);
  const modifiedFiles: Record<string, string> = { ...(existingLedger?.modifiedFiles || {}) };
  const recordModified = (relPath: string, absPath: string) => {
    const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isCoveredByCreated(norm, createdFiles) && fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      modifiedFiles[norm] = sha256File(absPath);
    }
  };
  const { manifests, sources, skillPaths, hookPaths, geminiContextFile } =
    collectThirdPartyManifests(pluginDir);

  // 1. Manifest
  const rootManifestPath = path.join(pluginDir, 'plugin.json');
  const nativeSubdirManifestPath = path.join(pluginDir, '.antigravity-plugin', 'plugin.json');
  const hasNativeSubdirManifest =
    fs.existsSync(nativeSubdirManifestPath) && fs.statSync(nativeSubdirManifestPath).isFile();

  if (opts.convertManifest) {
    if (hasNativeSubdirManifest && !fs.existsSync(rootManifestPath)) {
      // Antigravity prioritizes .antigravity-plugin/plugin.json over root plugin.json;
      // avoid generating a duplicate root plugin.json that agy validate warns is ignored.
    } else if (fs.existsSync(rootManifestPath)) {
      const existingRaw = readJsonc<Record<string, unknown>>(rootManifestPath, {});
      const sanitized = sanitizeManifest(existingRaw, fallbackSlug);
      // Do not inject repoUrl into an already-existing native plugin.json so upstream native manifests stay untouched.
      const enriched = applyManifestExtras(sanitized, pluginDir, manifests, undefined);
      if (JSON.stringify(existingRaw) !== JSON.stringify(enriched)) {
        if (!opts.dryRun) {
          writeJsonAtomic(rootManifestPath, enriched);
          recordModified('plugin.json', rootManifestPath);
        }
        actions.push({
          category: 'manifest',
          action: 'update',
          source: sources[0],
          target: 'plugin.json',
          detail: 'Enriched plugin.json with Antigravity metadata',
        });
      }
    } else if (manifests.length > 0) {
      const sanitized = sanitizeManifest(manifests[0], fallbackSlug);
      const enriched = applyManifestExtras(sanitized, pluginDir, manifests, repoUrl);
      if (!enriched.version) {
        enriched.version = '1.0.0';
      }
      if (!opts.dryRun) {
        writeJsonAtomic(rootManifestPath, enriched);
        createdFiles.add('plugin.json');
      }
      actions.push({
        category: 'manifest',
        action: 'create',
        source: sources[0],
        target: 'plugin.json',
        detail: `Converted ${sources[0]} to Antigravity plugin.json`,
      });
    } else if (fs.existsSync(path.join(pluginDir, 'SKILL.md'))) {
      const rootSkillPath = path.join(pluginDir, 'SKILL.md');
      const rawSkill = fs.readFileSync(rootSkillPath, 'utf8');
      const parsed = parseSkillMarkdown(rawSkill, fallbackSlug);
      const skillDestDir = path.join(pluginDir, 'skills', fallbackSlug);
      const skillDestFile = path.join(skillDestDir, 'SKILL.md');
      const skillDirExisted = fs.existsSync(skillDestDir);
      const skillFileExisted = fs.existsSync(skillDestFile);
      if (!opts.dryRun) {
        fs.mkdirSync(skillDestDir, { recursive: true });
        writeTextAtomic(skillDestFile, rawSkill);
        if (!hasGit) {
          fs.rmSync(rootSkillPath, { force: true });
        }
        for (const sub of ['scripts', 'references', 'examples', 'resources']) {
          const subSrc = path.join(pluginDir, sub);
          if (fs.existsSync(subSrc) && fs.statSync(subSrc).isDirectory()) {
            copyDirSafe(subSrc, path.join(skillDestDir, sub));
            if (!hasGit) {
              rmDirSafe(subSrc);
            }
          }
        }
        writeJsonAtomic(rootManifestPath, {
          name: fallbackSlug,
          version: '1.0.0',
          description: parsed.description || `Skill bundle imported as ${fallbackSlug}.`,
          ...(repoUrl ? { repository: repoUrl } : {}),
        });
        createdFiles.add('plugin.json');
        if (!skillDirExisted) {
          createdFiles.add(`skills/${fallbackSlug}`);
        } else if (!skillFileExisted) {
          createdFiles.add(`skills/${fallbackSlug}/SKILL.md`);
        } else {
          recordModified(`skills/${fallbackSlug}/SKILL.md`, skillDestFile);
        }
      } else {
        plannedMarkdownTargets.set(`skills/${fallbackSlug}/SKILL.md`, rawSkill);
      }
      actions.push({
        category: 'manifest',
        action: 'create',
        source: 'SKILL.md',
        target: 'plugin.json',
        detail: hasGit
          ? `Copied standalone SKILL.md into skills/${fallbackSlug}/SKILL.md + plugin.json (preserving Git-tracked root files)`
          : `Wrapped standalone SKILL.md into skills/${fallbackSlug}/SKILL.md + plugin.json`,
      });
    } else {
      const fallbackManifest: PluginManifest = applyManifestExtras(
        {
          name: fallbackSlug,
          description: `Plugin imported into Forge (${fallbackSlug}).`,
          ...(repoUrl ? { repository: repoUrl } : {}),
        },
        pluginDir,
        manifests,
        repoUrl
      );
      if (!fallbackManifest.version) {
        fallbackManifest.version = '1.0.0';
      }
      if (!opts.dryRun) {
        writeJsonAtomic(rootManifestPath, fallbackManifest);
        createdFiles.add('plugin.json');
      }
      actions.push({
        category: 'manifest',
        action: 'create',
        target: 'plugin.json',
        detail: 'Created Antigravity plugin.json manifest',
      });
    }
  }

  // 2. Stage nested skills
  if (opts.convertSkills) {
    const rootSkillsDir = path.join(pluginDir, 'skills');
    const alreadyHasRootSkills = listSkillDirsWithMarkdown(rootSkillsDir).length > 0;
    if (!alreadyHasRootSkills || opts.overwriteStaged) {
      const candidateRelDirs = [
        ...skillPaths,
        '.claude-plugin/skills',
        '.cursor-plugin/skills',
        '.codex-plugin/skills',
        '.claude/skills',
        '.agents/skills',
        '.agent/skills',
      ];
      const seen = new Set<string>();
      for (const rel of candidateRelDirs) {
        const trimmed = rel.trim().replace(/^\.[\\/]/, '');
        if (!trimmed) continue;
        let resolved: string;
        try {
          resolved = assertInsideRoot(path.join(pluginDir, trimmed), pluginDir);
        } catch {
          continue;
        }
        const norm = resolved.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);

        const found = listSkillDirsWithMarkdown(resolved);
        if (found.length === 0) continue;

        for (const skill of found) {
          const destSkillDir = assertInsideRoot(path.join(rootSkillsDir, skill.name), rootSkillsDir);
          const dirExisted = fs.existsSync(destSkillDir);
          const existsDest = fs.existsSync(path.join(destSkillDir, 'SKILL.md'));
          if (existsDest && !opts.overwriteStaged) continue;

          if (!opts.dryRun) {
            if (existsDest) rmDirSafe(destSkillDir);
            copyDirSafe(skill.fullPath, destSkillDir, { skipGit: true });
            if (!dirExisted) {
              createdFiles.add(`skills/${skill.name}`);
            } else {
              recordModified(`skills/${skill.name}/SKILL.md`, path.join(destSkillDir, 'SKILL.md'));
            }
          } else {
            plannedMarkdownTargets.set(
              `skills/${skill.name}/SKILL.md`,
              fs.readFileSync(path.join(skill.fullPath, 'SKILL.md'), 'utf8')
            );
          }
          actions.push({
            category: 'skills',
            action: existsDest ? 'update' : 'create',
            source: `${trimmed.replace(/\\/g, '/')}/${skill.name}`,
            target: `skills/${skill.name}/SKILL.md`,
            detail: `Staged skill "${skill.name}" into skills/`,
          });
        }
        break;
      }
    }
  }

  // 3. Convert slash commands (commands/**/*.md, commands/**/*.toml, .claude/commands/**, .claude-plugin/commands/**) -> skills/
  if (opts.convertCommands) {
    const rootSkillsDir = path.join(pluginDir, 'skills');
    for (const cmdRel of ['commands', '.claude/commands', '.claude-plugin/commands']) {
      const cmdDir = path.join(pluginDir, cmdRel);
      const cmdFiles = collectCommandFilesRecursive(cmdDir);
      for (const file of cmdFiles) {
        const { slug, isMd, isToml } = file;
        const destSkillDir = assertInsideRoot(path.join(rootSkillsDir, slug), rootSkillsDir);
        const destSkillFile = path.join(destSkillDir, 'SKILL.md');
        const dirExisted = fs.existsSync(destSkillDir);
        const existsDest = fs.existsSync(destSkillFile);
        if (existsDest && !opts.overwriteStaged) {
          continue;
        }

        const rawCmd = fs.readFileSync(file.fullPath, 'utf8');
        let desc = '';
        let body = '';
        if (isMd) {
          const parsed = parseSkillMarkdown(rawCmd, slug);
          const firstLine = parsed.body
            .split('\n')
            .map((l) => l.trim())
            .find((l) => l && !l.startsWith('#'));
          desc =
            parsed.description ||
            firstLine?.slice(0, 180) ||
            `Slash command converted from ${cmdRel}/${file.relPath}.`;
          body = parsed.body;
        } else {
          const parsedToml = parseGeminiTomlCommand(rawCmd);
          if (!parsedToml.prompt) continue;
          desc =
            parsedToml.description ||
            `Slash command converted from Gemini CLI ${cmdRel}/${file.relPath}.`;
          body = parsedToml.prompt;
        }

        const serialized = serializeSkillMarkdown(slug, desc, body);

        if (!opts.dryRun) {
          fs.mkdirSync(destSkillDir, { recursive: true });
          writeTextAtomic(destSkillFile, serialized);
          if (!dirExisted) {
            createdFiles.add(`skills/${slug}`);
          } else if (!existsDest) {
            createdFiles.add(`skills/${slug}/SKILL.md`);
          } else {
            recordModified(`skills/${slug}/SKILL.md`, destSkillFile);
          }
        } else {
          plannedMarkdownTargets.set(`skills/${slug}/SKILL.md`, serialized);
        }
        actions.push({
          category: 'commands',
          action: existsDest ? 'update' : 'create',
          source: `${cmdRel}/${file.relPath}`,
          target: `skills/${slug}/SKILL.md`,
          detail: `Converted ${isToml ? 'TOML ' : ''}slash command /${slug} to Antigravity skill`,
        });
      }
    }
  }

  // 4. Convert MCP Servers
  if (opts.convertMcp) {
    const rootMcp = path.join(pluginDir, 'mcp_config.json');
    const rootExists = fs.existsSync(rootMcp);
    let sourceServers: Record<string, McpServerConfig> | null = null;
    let sourceLabel = '';

    if (!rootExists) {
      for (const raw of manifests) {
        const entry = raw.mcpServers;
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          if (Object.keys(entry as Record<string, unknown>).length > 0) {
            sourceServers = entry as Record<string, McpServerConfig>;
            sourceLabel = 'manifest mcpServers';
            break;
          }
        } else if (typeof entry === 'string' && entry.trim()) {
          try {
            const refPath = assertInsideRoot(path.join(pluginDir, entry.trim()), pluginDir);
            if (fs.existsSync(refPath) && fs.statSync(refPath).isFile()) {
              const rawMcp = readJsonc<Record<string, unknown>>(refPath, {});
              const serversObj =
                rawMcp.mcpServers &&
                typeof rawMcp.mcpServers === 'object' &&
                !Array.isArray(rawMcp.mcpServers)
                  ? (rawMcp.mcpServers as Record<string, McpServerConfig>)
                  : (rawMcp as Record<string, McpServerConfig>);
              if (Object.keys(serversObj).length > 0) {
                sourceServers = serversObj;
                sourceLabel = entry.trim();
                break;
              }
            }
          } catch {
            // skip invalid path
          }
        }
      }

      if (!sourceServers) {
        for (const rel of [
          '.mcp.json',
          '.claude-plugin/.mcp.json',
          '.codex-plugin/mcp.json',
          '.cursor-plugin/mcp.json',
        ]) {
          const candidate = path.join(pluginDir, rel);
          if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
          const rawMcp = readJsonc<Record<string, unknown>>(candidate, {});
          const serversObj =
            rawMcp.mcpServers &&
            typeof rawMcp.mcpServers === 'object' &&
            !Array.isArray(rawMcp.mcpServers)
              ? (rawMcp.mcpServers as Record<string, McpServerConfig>)
              : (rawMcp as Record<string, McpServerConfig>);
          if (Object.keys(serversObj).length > 0) {
            sourceServers = serversObj;
            sourceLabel = rel;
            break;
          }
        }
      }
    } else {
      const existingMcp = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(rootMcp, {});
      if (existingMcp.mcpServers && Object.keys(existingMcp.mcpServers).length > 0) {
        sourceServers = existingMcp.mcpServers;
        sourceLabel = 'mcp_config.json';
      }
    }

    if (sourceServers || opts.preferPrebuiltMcp) {
      const convertedMap: Record<string, McpServerConfig> = {};
      const detailParts: string[] = [];
      if (sourceServers) {
        const skippedPlaceholders: string[] = [];
        for (const [srvName, srvCfg] of Object.entries(sourceServers)) {
          if (!srvCfg || typeof srvCfg !== 'object') continue;
          const { config, changes } = convertMcpConfigObject(srvCfg);
          const hasCommand = typeof config.command === 'string' && config.command.trim().length > 0;
          const hasUrl =
            (typeof config.url === 'string' && config.url.trim().length > 0) ||
            (typeof config.serverUrl === 'string' && config.serverUrl.trim().length > 0);
          if (!hasCommand && !hasUrl) {
            skippedPlaceholders.push(srvName);
            continue;
          }

          // Prevent npx self-hijack when pluginDir (or its workspaces) declares the same npm package name
          const pinned = hasCommand ? pinNpxPackageIfSelfHijack(pluginDir, config) : { config };
          if (pinned.pinnedPkg) {
            changes.push(`Pinned ${pinned.pinnedPkg}@latest to prevent npx local/workspace self-hijack`);
          }

          convertedMap[srvName] = pinned.config;
          if (changes.length > 0) {
            detailParts.push(`${srvName}: ${changes.join(', ')}`);
          }
        }
        if (skippedPlaceholders.length > 0) {
          detailParts.push(
            `Skipped unconfigured placeholder server(s) with empty url/command: ${skippedPlaceholders.join(', ')}`
          );
        }
      }

      if (opts.preferPrebuiltMcp) {
        const existingNames = Object.keys(convertedMap);
        const preferredName = existingNames.length === 1 ? existingNames[0] : undefined;
        const prebuilt = detectServerJsonPrebuilt(pluginDir, preferredName);
        if (prebuilt) {
          const targetKey = prebuilt.serverName;
          const existingCfg = convertedMap[targetKey];
          const nextCfg: McpServerConfig = {
            ...prebuilt.config,
            ...(existingCfg?.env && Object.keys(existingCfg.env).length > 0
              ? { env: { ...(prebuilt.config.env || {}), ...existingCfg.env } }
              : {}),
            ...(existingCfg?.headers && Object.keys(existingCfg.headers).length > 0
              ? { headers: { ...(prebuilt.config.headers || {}), ...existingCfg.headers } }
              : {}),
          };
          if (JSON.stringify(existingCfg) !== JSON.stringify(nextCfg)) {
            convertedMap[targetKey] = nextCfg;
            detailParts.push(
              `${targetKey}: switched to official prebuilt package from server.json (${prebuilt.commandPreview})`
            );
            sourceLabel = 'server.json';
          }
        }
      }

      if (Object.keys(convertedMap).length > 0) {
        const serialized = JSON.stringify({ mcpServers: convertedMap }, null, 2);
        const prevText = rootExists ? fs.readFileSync(rootMcp, 'utf8').trim() : '';
        const shouldWrite =
          !rootExists ||
          detailParts.length > 0 ||
          (opts.overwriteStaged && serialized.trim() !== prevText);
        if (shouldWrite && (!rootExists || serialized.trim() !== prevText)) {
          if (!opts.dryRun) {
            writeJsonAtomic(rootMcp, { mcpServers: convertedMap });
            if (!rootExists) {
              createdFiles.add('mcp_config.json');
            } else {
              recordModified('mcp_config.json', rootMcp);
            }
          }
          actions.push({
            category: 'mcp',
            action: rootExists ? 'update' : 'create',
            source: sourceLabel,
            target: 'mcp_config.json',
            detail:
              detailParts.join('; ') ||
              `Staged ${Object.keys(convertedMap).length} MCP server(s) into mcp_config.json`,
          });
        }
      }
    }
  }

  // 5. Convert Rules (CLAUDE.md, .cursorrules, .windsurfrules, .clinerules, .github/copilot-instructions.md, .cursor/rules/*.mdc)
  if (opts.convertRules) {
    const rulesDir = path.join(pluginDir, 'rules');
    const rawSingleRuleFiles: Array<{ rel: string; defaultTarget: string }> = [
      ...(geminiContextFile ? [{ rel: geminiContextFile, defaultTarget: 'AGENTS.md' }] : []),
      { rel: 'AGENTS.md', defaultTarget: 'AGENTS.md' },
      { rel: 'GEMINI.md', defaultTarget: 'AGENTS.md' },
      { rel: 'CLAUDE.md', defaultTarget: 'AGENTS.md' },
      { rel: '.cursorrules', defaultTarget: 'AGENTS.md' },
      { rel: '.windsurfrules', defaultTarget: 'AGENTS.md' },
      { rel: '.clinerules', defaultTarget: 'AGENTS.md' },
      { rel: '.github/copilot-instructions.md', defaultTarget: 'copilot-instructions.md' },
    ];
    const seenRuleRels = new Set<string>();
    const singleRuleFiles = rawSingleRuleFiles.filter((item) => {
      const key = item.rel.replace(/^\.[\\/]/, '').replace(/\\/g, '/').toLowerCase();
      if (seenRuleRels.has(key)) return false;
      seenRuleRels.add(key);
      return true;
    });

    let agentsOccupied = fs.existsSync(path.join(rulesDir, 'AGENTS.md'));
    for (const item of singleRuleFiles) {
      let srcPath: string;
      try {
        srcPath = assertInsideRoot(path.join(pluginDir, item.rel), pluginDir);
      } catch {
        continue;
      }
      if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) continue;

      let targetName = item.defaultTarget;
      if (targetName === 'AGENTS.md' && agentsOccupied) {
        targetName = `${normalizeSlug(path.basename(item.rel).replace(/^\./, '').replace(/\.md$/i, ''))}.md`;
      }

      const destPath = assertInsideRoot(path.join(rulesDir, targetName), rulesDir);
      const existsDest = fs.existsSync(destPath);
      if (existsDest && !opts.overwriteStaged) continue;

      const rawContent = fs.readFileSync(srcPath, 'utf8');
      const content =
        targetName === 'AGENTS.md'
          ? rawContent
          : ensureAlwaysOnRuleFrontmatter(rawContent);
      if (!opts.dryRun) {
        fs.mkdirSync(rulesDir, { recursive: true });
        writeTextAtomic(destPath, content);
        if (!existsDest) {
          createdFiles.add(`rules/${targetName}`);
        } else {
          recordModified(`rules/${targetName}`, destPath);
        }
      } else {
        plannedMarkdownTargets.set(`rules/${targetName}`, content);
      }
      if (targetName === 'AGENTS.md') {
        agentsOccupied = true;
      }
      actions.push({
        category: 'rules',
        action: existsDest ? 'update' : 'create',
        source: item.rel,
        target: `rules/${targetName}`,
        detail: `Converted ${item.rel} -> rules/${targetName}`,
      });
    }

    const cursorRulesDir = path.join(pluginDir, '.cursor', 'rules');
    if (fs.existsSync(cursorRulesDir) && fs.statSync(cursorRulesDir).isDirectory()) {
      for (const entry of fs.readdirSync(cursorRulesDir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(mdc|md)$/i.test(entry.name)) continue;
        const baseName = `${normalizeSlug(entry.name.replace(/\.(mdc|md)$/i, ''))}.md`;
        const destPath = assertInsideRoot(path.join(rulesDir, baseName), rulesDir);
        const existsDest = fs.existsSync(destPath);
        if (existsDest && !opts.overwriteStaged) continue;

        const rawRule = fs.readFileSync(path.join(cursorRulesDir, entry.name), 'utf8');
        const translated = translateCursorMdcRule(rawRule);
        if (!opts.dryRun) {
          fs.mkdirSync(rulesDir, { recursive: true });
          writeTextAtomic(destPath, translated);
          if (!existsDest) {
            createdFiles.add(`rules/${baseName}`);
          } else {
            recordModified(`rules/${baseName}`, destPath);
          }
        } else {
          plannedMarkdownTargets.set(`rules/${baseName}`, translated);
        }
        actions.push({
          category: 'rules',
          action: existsDest ? 'update' : 'create',
          source: `.cursor/rules/${entry.name}`,
          target: `rules/${baseName}`,
          detail: `Converted Cursor rule ${entry.name} -> rules/${baseName}`,
        });
      }
    }

    // Ensure any pre-existing non-AGENTS/GEMINI rules/*.md have valid Antigravity `trigger:` frontmatter
    // (Antigravity silently ignores rules/*.md without a valid trigger).
    if (fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()) {
      for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
        if (entry.name === 'AGENTS.md' || entry.name === 'GEMINI.md') continue;
        const rulePath = path.join(rulesDir, entry.name);
        const rawRule = fs.readFileSync(rulePath, 'utf8');
        if (hasValidAntigravityRuleTrigger(rawRule)) continue;
        const normalized = ensureAlwaysOnRuleFrontmatter(rawRule);
        if (!opts.dryRun) {
          writeTextAtomic(rulePath, normalized);
          recordModified(`rules/${entry.name}`, rulePath);
        } else {
          plannedMarkdownTargets.set(`rules/${entry.name}`, normalized);
        }
        actions.push({
          category: 'rules',
          action: 'update',
          source: `rules/${entry.name}`,
          target: `rules/${entry.name}`,
          detail: 'Added missing Antigravity trigger: always_on frontmatter',
        });
      }
    }
  }

  // 6. Convert Hooks (hooks.json, manifest-declared hook paths, or standard hooks/hooks.json locations)
  if (opts.convertHooks) {
    const rootHooks = path.join(pluginDir, 'hooks.json');
    const rootExists = fs.existsSync(rootHooks);
    const sourceHookEntries: Array<{ fullPath: string; label: string; defaultName: string }> = [];

    if (!rootExists) {
      const seenPaths = new Set<string>();
      const candidateRels = [
        ...hookPaths.map((p) => p.replace(/^\.[\\/]/, '').replace(/\\/g, '/')),
        'hooks/hooks.json',
        '.claude-plugin/hooks/hooks.json',
        '.claude-plugin/hooks.json',
      ];
      for (const rel of candidateRels) {
        if (!rel) continue;
        let candidate: string;
        try {
          candidate = assertInsideRoot(path.join(pluginDir, rel), pluginDir);
        } catch {
          continue;
        }
        const normKey = path.resolve(candidate).toLowerCase();
        if (seenPaths.has(normKey)) continue;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          seenPaths.add(normKey);
          const stem = normalizeSlug(path.basename(rel, path.extname(rel)));
          const defaultName =
            stem === 'hooks' ? `${fallbackSlug}-hooks` : `${fallbackSlug}-${stem}`;
          sourceHookEntries.push({ fullPath: candidate, label: rel, defaultName });
        }
      }
    } else {
      sourceHookEntries.push({
        fullPath: rootHooks,
        label: 'hooks.json',
        defaultName: `${fallbackSlug}-hooks`,
      });
    }

    if (sourceHookEntries.length > 0) {
      const mergedConverted: Record<string, HookSpec> = {};
      const allChanges: string[] = [];
      const usedLabels: string[] = [];

      for (const entry of sourceHookEntries) {
        const rawHooks = readJsonc<unknown>(entry.fullPath, {});
        const { hooks: converted, changes } = convertHooksObject(rawHooks, entry.defaultName);
        if (Object.keys(converted).length > 0) {
          Object.assign(mergedConverted, converted);
          usedLabels.push(entry.label);
          for (const ch of changes) {
            if (!allChanges.includes(ch)) allChanges.push(ch);
          }
        }
      }

      if (Object.keys(mergedConverted).length > 0) {
        const serialized = JSON.stringify(mergedConverted, null, 2);
        const prevText = rootExists ? fs.readFileSync(rootHooks, 'utf8').trim() : '';
        const shouldWrite =
          !rootExists ||
          allChanges.length > 0 ||
          (opts.overwriteStaged && serialized.trim() !== prevText);
        if (shouldWrite && (!rootExists || serialized.trim() !== prevText)) {
          if (!opts.dryRun) {
            writeJsonAtomic(rootHooks, mergedConverted);
            if (!rootExists) {
              createdFiles.add('hooks.json');
            } else {
              recordModified('hooks.json', rootHooks);
            }
          }
          actions.push({
            category: 'hooks',
            action: rootExists ? 'update' : 'create',
            source: usedLabels.join(', '),
            target: 'hooks.json',
            detail:
              allChanges.join('; ') || 'Converted lifecycle hooks into Antigravity hooks.json',
          });
        }
      }
    }
  }

  // 7. Optional other-agent reference normalization across staged skills & rules
  if (opts.rewriteAgentRefs) {
    const filesToCheck = new Map<string, { absPath?: string; content: string }>();

    const rootSkillsDir = path.join(pluginDir, 'skills');
    if (fs.existsSync(rootSkillsDir) && fs.statSync(rootSkillsDir).isDirectory()) {
      for (const entry of fs.readdirSync(rootSkillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillMd = path.join(rootSkillsDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillMd)) {
          filesToCheck.set(`skills/${entry.name}/SKILL.md`, {
            absPath: skillMd,
            content: fs.readFileSync(skillMd, 'utf8'),
          });
        }
      }
    }

    const rulesDir = path.join(pluginDir, 'rules');
    if (fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()) {
      for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
        const ruleMd = path.join(rulesDir, entry.name);
        filesToCheck.set(`rules/${entry.name}`, {
          absPath: ruleMd,
          content: fs.readFileSync(ruleMd, 'utf8'),
        });
      }
    }

    for (const [relTarget, plannedContent] of plannedMarkdownTargets.entries()) {
      if (!filesToCheck.has(relTarget)) {
        filesToCheck.set(relTarget, { content: plannedContent });
      }
    }

    for (const [relTarget, info] of filesToCheck.entries()) {
      const normalized = normalizeMarkdownForAntigravity(info.content);
      if (normalized.replacements > 0) {
        if (!opts.dryRun && info.absPath) {
          writeTextAtomic(info.absPath, normalized.text);
          recordModified(relTarget, info.absPath);
        }
        actions.push({
          category: 'text',
          action: 'update',
          target: relTarget,
          detail: `Rewrote ${normalized.replacements} ref(s): ${normalized.details.join(', ')}`,
        });
      }
    }
  }

  if (
    !opts.dryRun &&
    (createdFiles.size > 0 ||
      Object.keys(modifiedFiles).length > 0 ||
      actions.length > 0 ||
      Boolean(existingLedger))
  ) {
    const cleanModified: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(modifiedFiles)) {
      if (isCoveredByCreated(rel, createdFiles)) continue;
      try {
        const abs = assertInsideRoot(path.join(pluginDir, rel), pluginDir);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          cleanModified[rel] = sha256File(abs);
        }
      } catch {
        cleanModified[rel] = hash;
      }
    }

    const savedOptions: ConvertOptions = {
      convertManifest: opts.convertManifest,
      convertSkills: opts.convertSkills,
      convertCommands: opts.convertCommands,
      convertMcp: opts.convertMcp,
      convertRules: opts.convertRules,
      convertHooks: opts.convertHooks,
      rewriteAgentRefs: opts.rewriteAgentRefs,
      overwriteStaged: opts.overwriteStaged,
      preferPrebuiltMcp: opts.preferPrebuiltMcp,
      dryRun: false,
    };
    const nextLedger: ForgeConvertLedger = {
      version: 1,
      convertedAt: new Date().toISOString(),
      options: savedOptions,
      ...(repoUrl || existingLedger?.repoUrl ? { repoUrl: repoUrl || existingLedger?.repoUrl } : {}),
      createdFiles: [...createdFiles].sort(),
      modifiedFiles: cleanModified,
      ...(existingLedger?.preservedExcludedPaths && existingLedger.preservedExcludedPaths.length > 0
        ? { preservedExcludedPaths: existingLedger.preservedExcludedPaths }
        : {}),
    };
    writeJsonAtomic(path.join(pluginDir, FORGE_CONVERT_LEDGER), nextLedger);
    if (hasGit) {
      syncGitInfoExclude(pluginDir, [
        FORGE_CONVERT_LEDGER,
        ...nextLedger.createdFiles,
        ...(nextLedger.preservedExcludedPaths || []),
      ]);
    }
  }

  const summary =
    actions.length === 0
      ? 'Already Antigravity-compatible — no changes needed.'
      : opts.dryRun
        ? `${actions.length} conversion step(s) ready to apply.`
        : `Applied ${actions.length} Antigravity conversion step(s).`;

  const warnings = detectWindowsShellIssues(pluginDir, {
    includeDisabledHooks: true,
    includeUnconvertedSources: true,
  }).map((w) => w.reason);

  return {
    detectedFormats,
    dryRun: opts.dryRun,
    actions,
    ...(warnings.length > 0 ? { warnings } : {}),
    summary,
  };
}

export function convertSkillFileForAntigravity(
  skillFilePath: string,
  slug: string,
  options: { rewriteAgentRefs?: boolean; dryRun?: boolean } = {}
): ConvertReport {
  const dryRun = Boolean(options.dryRun);
  const actions: ConvertAction[] = [];
  const raw = fs.readFileSync(skillFilePath, 'utf8');
  const parsed = parseSkillMarkdown(raw, slug);
  const hasFrontmatter = /^---\r?\n/.test(raw);
  const cleanName = normalizeSlug(parsed.name || slug);

  let nextBody = parsed.body;
  if (options.rewriteAgentRefs) {
    const norm = normalizeMarkdownForAntigravity(nextBody);
    if (norm.replacements > 0) {
      nextBody = norm.text;
      actions.push({
        category: 'text',
        action: 'update',
        target: `skills/${slug}/SKILL.md`,
        detail: `Rewrote ${norm.replacements} ref(s): ${norm.details.join(', ')}`,
      });
    }
  }

  let nextDesc = parsed.description.trim();
  if (!hasFrontmatter || !nextDesc) {
    const firstLine = nextBody
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    nextDesc = nextDesc || firstLine?.slice(0, 180) || `Skill converted for Antigravity: ${cleanName}.`;
    actions.push({
      category: 'skills',
      action: 'update',
      target: `skills/${slug}/SKILL.md`,
      detail: 'Added Antigravity YAML frontmatter (name + description)',
    });
  } else if (cleanName !== parsed.name.trim()) {
    actions.push({
      category: 'skills',
      action: 'update',
      target: `skills/${slug}/SKILL.md`,
      detail: `Normalized skill frontmatter name "${parsed.name}" -> "${cleanName}"`,
    });
  }

  if (actions.length > 0 && !dryRun) {
    writeTextAtomic(skillFilePath, serializeSkillMarkdown(cleanName, nextDesc, nextBody));
  }

  const detectedFormats: string[] = [];
  if (/\.claude|CLAUDE\.md|AskUserQuestion/i.test(raw)) detectedFormats.push('Claude Code');
  if (/\.cursorrules|\.cursor\//i.test(raw)) detectedFormats.push('Cursor');
  if (detectedFormats.length === 0) detectedFormats.push(hasFrontmatter ? 'SKILL.md' : 'Raw Markdown');

  return {
    detectedFormats,
    dryRun,
    actions,
    summary:
      actions.length === 0
        ? 'Skill is already Antigravity-compatible.'
        : dryRun
          ? `${actions.length} skill conversion(s) ready.`
          : `Applied ${actions.length} skill conversion(s).`,
  };
}
