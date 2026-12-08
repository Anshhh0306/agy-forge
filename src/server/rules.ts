import fs from 'node:fs';
import path from 'node:path';
import { writeTextAtomic } from './fs-utils.js';
import {
  assertInsideRoot,
  assertValidFileName,
  assertValidSlug,
  findNativeManifestPath,
  getBuiltinPluginsRoot,
  isBuiltinPath,
  resolveScopeRoot,
} from './paths.js';
import type { RuleEntry, RuleLocation, ScopeKind } from './types.js';

export const RULE_LIMIT_BYTES = 24_000;

function buildRuleEntry(
  filePath: string,
  relativeLabel: string,
  location: RuleLocation,
  isBuiltin: boolean,
  pluginDir?: string
): RuleEntry {
  const content = fs.readFileSync(filePath, 'utf8');
  return {
    id: path.resolve(filePath),
    fileName: path.basename(filePath),
    relativeLabel,
    location,
    pluginDir,
    isBuiltin,
    filePath: path.resolve(filePath),
    content,
    byteSize: Buffer.byteLength(content, 'utf8'),
    limitBytes: RULE_LIMIT_BYTES,
  };
}

export function listRules(
  scope: ScopeKind,
  scopeRoot: string,
  workspaceRoot: string | undefined,
  includeBuiltin: boolean
): RuleEntry[] {
  const results: RuleEntry[] = [];
  const rootFilesDir = scope === 'workspace' && workspaceRoot ? workspaceRoot : scopeRoot;

  for (const [name, loc] of [
    ['AGENTS.md', 'root_agents'],
    ['GEMINI.md', 'root_gemini'],
  ] as const) {
    const candidate = path.join(rootFilesDir, name);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      results.push(
        buildRuleEntry(
          candidate,
          scope === 'workspace' ? name : `~/.gemini/config/${name}`,
          loc,
          false
        )
      );
    }
  }

  const rulesDir = path.join(scopeRoot, 'rules');
  if (fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const filePath = path.join(rulesDir, entry.name);
        results.push(
          buildRuleEntry(filePath, `rules/${entry.name}`, 'rules_dir', false)
        );
      }
    }
  }

  const userPluginsDir = path.join(scopeRoot, 'plugins');
  if (fs.existsSync(userPluginsDir) && fs.statSync(userPluginsDir).isDirectory()) {
    for (const pluginEntry of fs.readdirSync(userPluginsDir, { withFileTypes: true })) {
      if (!pluginEntry.isDirectory()) continue;
      const pRulesDir = path.join(userPluginsDir, pluginEntry.name, 'rules');
      if (!fs.existsSync(pRulesDir) || !fs.statSync(pRulesDir).isDirectory()) continue;
      for (const fileEntry of fs.readdirSync(pRulesDir, { withFileTypes: true })) {
        if (fileEntry.isFile() && fileEntry.name.toLowerCase().endsWith('.md')) {
          const filePath = path.join(pRulesDir, fileEntry.name);
          results.push(
            buildRuleEntry(
              filePath,
              `plugins/${pluginEntry.name}/rules/${fileEntry.name}`,
              'plugin_rules',
              false,
              pluginEntry.name
            )
          );
        }
      }
    }
  }

  if (includeBuiltin) {
    const builtinRoot = getBuiltinPluginsRoot();
    if (fs.existsSync(builtinRoot) && fs.statSync(builtinRoot).isDirectory()) {
      for (const pluginEntry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!pluginEntry.isDirectory()) continue;
        const pRulesDir = path.join(builtinRoot, pluginEntry.name, 'rules');
        if (!fs.existsSync(pRulesDir) || !fs.statSync(pRulesDir).isDirectory()) continue;
        for (const fileEntry of fs.readdirSync(pRulesDir, { withFileTypes: true })) {
          if (fileEntry.isFile() && fileEntry.name.toLowerCase().endsWith('.md')) {
            const filePath = path.join(pRulesDir, fileEntry.name);
            results.push(
              buildRuleEntry(
                filePath,
                `builtin/${pluginEntry.name}/rules/${fileEntry.name}`,
                'plugin_rules',
                true,
                pluginEntry.name
              )
            );
          }
        }
      }
    }
  }

  results.sort((a, b) => {
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    return a.relativeLabel.localeCompare(b.relativeLabel);
  });
  return results;
}

function resolveRuleTargetPath(params: {
  scope: ScopeKind;
  workspacePath?: string;
  location: RuleLocation;
  fileName?: string;
  pluginDir?: string;
  filePath?: string;
  createDirs: boolean;
}): string {
  const { scopeRoot, workspaceRoot } = resolveScopeRoot(
    params.scope,
    params.workspacePath,
    params.createDirs
  );
  const allowedBase =
    params.scope === 'workspace' && workspaceRoot ? workspaceRoot : scopeRoot;

  if (params.filePath && params.filePath.trim()) {
    const resolved = assertInsideRoot(params.filePath.trim(), allowedBase);
    if (isBuiltinPath(resolved)) {
      throw new Error('Built-in plugin rules cannot be modified.');
    }
    return resolved;
  }

  if (params.location === 'root_agents') {
    return assertInsideRoot(path.join(allowedBase, 'AGENTS.md'), allowedBase);
  }
  if (params.location === 'root_gemini') {
    return assertInsideRoot(path.join(allowedBase, 'GEMINI.md'), allowedBase);
  }

  const rawName = params.fileName?.trim() || (params.location === 'plugin_rules' ? 'AGENTS.md' : 'custom-rule.md');
  const ensuredMd = rawName.toLowerCase().endsWith('.md') ? rawName : `${rawName}.md`;
  const cleanFileName = assertValidFileName(ensuredMd);

  if (params.location === 'rules_dir') {
    const dir = assertInsideRoot(path.join(scopeRoot, 'rules'), scopeRoot);
    if (params.createDirs) fs.mkdirSync(dir, { recursive: true });
    return assertInsideRoot(path.join(dir, cleanFileName), dir);
  }

  if (!params.pluginDir) {
    throw new Error('Plugin directory is required for plugin rules.');
  }
  const cleanDir = assertValidSlug(params.pluginDir, 'Plugin directory');
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginRoot = assertInsideRoot(path.join(pluginsRoot, cleanDir), pluginsRoot);
  if (isBuiltinPath(pluginRoot)) {
    throw new Error('Built-in plugin rules cannot be modified.');
  }
  if (!findNativeManifestPath(pluginRoot)) {
    throw new Error(`Plugin "${cleanDir}" does not exist.`);
  }
  const pRulesDir = assertInsideRoot(path.join(pluginRoot, 'rules'), pluginRoot);
  if (params.createDirs) fs.mkdirSync(pRulesDir, { recursive: true });
  return assertInsideRoot(path.join(pRulesDir, cleanFileName), pRulesDir);
}

export function saveRule(params: {
  scope: ScopeKind;
  workspacePath?: string;
  location: RuleLocation;
  fileName?: string;
  pluginDir?: string;
  filePath?: string;
  content: string;
}): { filePath: string; byteSize: number } {
  const targetPath = resolveRuleTargetPath({ ...params, createDirs: true });
  const normalized = params.content.replace(/\r\n/g, '\n');
  writeTextAtomic(targetPath, normalized);
  return {
    filePath: targetPath,
    byteSize: Buffer.byteLength(normalized, 'utf8'),
  };
}

export function deleteRule(params: {
  scope: ScopeKind;
  workspacePath?: string;
  filePath: string;
}): { filePath: string } {
  const { scopeRoot, workspaceRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const allowedBase =
    params.scope === 'workspace' && workspaceRoot ? workspaceRoot : scopeRoot;
  const resolved = assertInsideRoot(params.filePath.trim(), allowedBase);
  if (isBuiltinPath(resolved)) {
    throw new Error('Built-in plugin rules cannot be deleted.');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`Rule file does not exist: ${resolved}`);
  }
  fs.rmSync(resolved, { force: true });
  return { filePath: resolved };
}
