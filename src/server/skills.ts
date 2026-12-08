import fs from 'node:fs';
import path from 'node:path';
import {
  convertSkillFileForAntigravity,
  parseSkillMarkdown,
  serializeSkillMarkdown,
} from './converter.js';
import {
  copyDirSafe,
  rmDirSafe,
  writeTextAtomic,
} from './fs-utils.js';
import { parseGitSource, runGit } from './git.js';
import {
  assertInsideRoot,
  assertValidSlug,
  expandHome,
  findNativeManifestPath,
  getBuiltinPluginsRoot,
  isBuiltinPath,
  normalizeSlug,
  resolveScopeRoot,
} from './paths.js';
import type { ConvertReport, ScopeKind, SkillEntry } from './types.js';

export { parseSkillMarkdown, serializeSkillMarkdown };

function resolveSkillsContainer(
  scope: ScopeKind,
  workspacePath: string | undefined,
  target: 'scope' | 'plugin',
  pluginDir: string | undefined,
  createDirs: boolean
): string {
  const { scopeRoot } = resolveScopeRoot(scope, workspacePath, createDirs);
  if (target === 'scope') {
    const dir = assertInsideRoot(path.join(scopeRoot, 'skills'), scopeRoot);
    if (createDirs) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  if (!pluginDir) {
    throw new Error('Plugin directory is required when target is "plugin".');
  }
  const cleanDir = assertValidSlug(pluginDir, 'Plugin directory');
  const pluginsRoot = path.join(scopeRoot, 'plugins');
  const pluginRoot = assertInsideRoot(path.join(pluginsRoot, cleanDir), pluginsRoot);
  if (isBuiltinPath(pluginRoot)) {
    throw new Error('Cannot modify skills inside a built-in plugin.');
  }
  if (!findNativeManifestPath(pluginRoot)) {
    throw new Error(`Plugin "${cleanDir}" does not exist.`);
  }
  const dir = assertInsideRoot(path.join(pluginRoot, 'skills'), pluginRoot);
  if (createDirs) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listSkills(scopeRoot: string, includeBuiltin: boolean): SkillEntry[] {
  const results: SkillEntry[] = [];

  const scanSkillsDir = (
    skillsContainer: string,
    target: 'scope' | 'plugin',
    pluginDir: string | undefined,
    isBuiltin: boolean
  ) => {
    if (!fs.existsSync(skillsContainer) || !fs.statSync(skillsContainer).isDirectory()) {
      return;
    }
    for (const entry of fs.readdirSync(skillsContainer, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(skillsContainer, entry.name);
      const skillMd = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;

      const rawContent = fs.readFileSync(skillMd, 'utf8');
      const parsed = parseSkillMarkdown(rawContent, entry.name);
      const extraFiles = fs
        .readdirSync(skillDir)
        .filter((f) => f !== 'SKILL.md')
        .sort();

      results.push({
        slug: entry.name,
        name: parsed.name,
        description: parsed.description,
        body: parsed.body,
        rawContent,
        target,
        pluginDir,
        isBuiltin,
        dirPath: skillDir,
        filePath: skillMd,
        extraFiles,
      });
    }
  };

  scanSkillsDir(path.join(scopeRoot, 'skills'), 'scope', undefined, false);

  const userPluginsDir = path.join(scopeRoot, 'plugins');
  if (fs.existsSync(userPluginsDir) && fs.statSync(userPluginsDir).isDirectory()) {
    for (const entry of fs.readdirSync(userPluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      scanSkillsDir(
        path.join(userPluginsDir, entry.name, 'skills'),
        'plugin',
        entry.name,
        false
      );
    }
  }

  if (includeBuiltin) {
    const builtinRoot = getBuiltinPluginsRoot();
    if (fs.existsSync(builtinRoot) && fs.statSync(builtinRoot).isDirectory()) {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        scanSkillsDir(
          path.join(builtinRoot, entry.name, 'skills'),
          'plugin',
          entry.name,
          true
        );
      }
    }
  }

  results.sort((a, b) => {
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  return results;
}

export function saveSkill(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  slug: string;
  originalSlug?: string;
  name: string;
  description: string;
  body: string;
}): { slug: string; filePath: string } {
  const slug = assertValidSlug(params.slug, 'Skill directory slug');
  const skillName = assertValidSlug(params.name || slug, 'Skill frontmatter name');
  const description = params.description.trim();
  if (!description) {
    throw new Error('Skill description is required so the agent knows when to activate it.');
  }

  const container = resolveSkillsContainer(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );

  const skillDir = assertInsideRoot(path.join(container, slug), container);
  if (params.originalSlug && params.originalSlug !== slug) {
    const prevSlug = assertValidSlug(params.originalSlug, 'Previous skill slug');
    const prevDir = assertInsideRoot(path.join(container, prevSlug), container);
    if (fs.existsSync(prevDir)) {
      if (fs.existsSync(skillDir)) {
        throw new Error(`Target skill "${slug}" already exists.`);
      }
      fs.renameSync(prevDir, skillDir);
    }
  }

  fs.mkdirSync(skillDir, { recursive: true });
  const filePath = path.join(skillDir, 'SKILL.md');
  writeTextAtomic(filePath, serializeSkillMarkdown(skillName, description, params.body));

  return { slug, filePath };
}

function copyImportedSkillFolder(
  sourceCandidate: string,
  destDir: string,
  slug: string
): void {
  const stat = fs.statSync(sourceCandidate);
  if (stat.isFile()) {
    fs.mkdirSync(destDir, { recursive: true });
    const raw = fs.readFileSync(sourceCandidate, 'utf8');
    const parsed = parseSkillMarkdown(raw, slug);
    const hasFrontmatter = /^---\r?\n/.test(raw);
    const content = hasFrontmatter
      ? raw
      : serializeSkillMarkdown(
          slug,
          parsed.description || `Imported skill: ${slug}.`,
          parsed.body
        );
    writeTextAtomic(path.join(destDir, 'SKILL.md'), content);
    return;
  }

  copyDirSafe(sourceCandidate, destDir, { skipGit: true });

  // Locate SKILL.md inside copied dir or nested skills/<slug>/SKILL.md
  const directSkill = path.join(destDir, 'SKILL.md');
  if (!fs.existsSync(directSkill)) {
    const readme = path.join(destDir, 'README.md');
    const fallbackBody = fs.existsSync(readme)
      ? fs.readFileSync(readme, 'utf8')
      : `# ${slug}\n\nImported from external source.\n`;
    writeTextAtomic(
      directSkill,
      serializeSkillMarkdown(slug, `Imported skill: ${slug}.`, fallbackBody)
    );
  }
}

function locateSkillDirectoryInRepo(cloneDir: string, skillId: string): string {
  const wanted = skillId.trim().toLowerCase();
  const directCandidates = [
    path.join(cloneDir, 'skills', skillId),
    path.join(cloneDir, '.agents', 'skills', skillId),
    path.join(cloneDir, '.claude', 'skills', skillId),
    path.join(cloneDir, skillId),
  ];

  for (const candidate of directCandidates) {
    try {
      const inside = assertInsideRoot(candidate, cloneDir);
      if (fs.existsSync(path.join(inside, 'SKILL.md'))) {
        return inside;
      }
    } catch {
      // ignore invalid subpath candidates
    }
  }

  const skippedDirs = new Set(['.git', 'node_modules', 'dist', '.next']);
  const discovered: Array<{ dir: string; folder: string; fmName: string }> = [];

  const scan = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const skillMd = path.join(dir, 'SKILL.md');
    if (dir !== cloneDir && fs.existsSync(skillMd)) {
      const folder = path.basename(dir);
      const parsed = parseSkillMarkdown(fs.readFileSync(skillMd, 'utf8'), folder);
      discovered.push({
        dir,
        folder: folder.toLowerCase(),
        fmName: parsed.name.trim().toLowerCase(),
      });
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || skippedDirs.has(entry.name)) continue;
      scan(path.join(dir, entry.name), depth + 1);
    }
  };

  scan(cloneDir, 0);

  const exactMatch = discovered.find((d) => d.folder === wanted || d.fmName === wanted);
  if (exactMatch) {
    return exactMatch.dir;
  }

  if (fs.existsSync(path.join(cloneDir, 'SKILL.md'))) {
    return cloneDir;
  }

  if (discovered.length > 0) {
    const sampleNames = discovered
      .slice(0, 10)
      .map((d) => path.relative(cloneDir, d.dir).replace(/\\/g, '/'))
      .join(', ');
    throw new Error(
      `Skill "${skillId}" was not found inside the repository. Found skill folders: ${sampleNames}`
    );
  }

  throw new Error(
    `Could not locate SKILL.md for "${skillId}" inside repository.`
  );
}

export async function importSkillFromGit(params: {
  url: string;
  branch?: string;
  subpath?: string;
  skillId?: string;
  slug?: string;
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  overwrite?: boolean;
  convertForAntigravity?: boolean;
  rewriteAgentRefs?: boolean;
  dataDir: string;
}): Promise<{ slug: string; filePath: string; convertReport?: ConvertReport }> {
  const parsed = parseGitSource(params.url, params.branch, params.subpath);
  const defaultSlug =
    !params.subpath && params.skillId?.trim()
      ? normalizeSlug(params.skillId)
      : parsed.suggestedSlug;
  const slug = assertValidSlug(
    params.slug?.trim() ? params.slug.trim() : defaultSlug,
    'Skill directory slug'
  );

  const container = resolveSkillsContainer(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );
  const destDir = assertInsideRoot(path.join(container, slug), container);
  if (fs.existsSync(destDir) && !params.overwrite) {
    throw new Error(`Skill "${slug}" already exists. Enable overwrite to replace it.`);
  }

  const tmpRoot = path.join(
    params.dataDir,
    'tmp',
    `skill-clone-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  const cloneDir = path.join(tmpRoot, 'repo');
  const stageDir = path.join(tmpRoot, 'stage');
  fs.mkdirSync(tmpRoot, { recursive: true });

  try {
    const cloneArgs = ['clone', '--depth', '1'];
    if (parsed.branch) {
      cloneArgs.push('--branch', parsed.branch);
    }
    cloneArgs.push('--', parsed.repoUrl, cloneDir);
    await runGit(cloneArgs);

    let sourceTarget = cloneDir;
    if (parsed.subpath) {
      sourceTarget = assertInsideRoot(path.join(cloneDir, parsed.subpath), cloneDir);
      if (!fs.existsSync(sourceTarget)) {
        throw new Error(`Subpath "${parsed.subpath}" not found in ${parsed.repoUrl}.`);
      }
      if (fs.statSync(sourceTarget).isFile() && path.basename(sourceTarget).toUpperCase() === 'SKILL.MD') {
        sourceTarget = path.dirname(sourceTarget);
      }
    } else if (params.skillId?.trim()) {
      sourceTarget = locateSkillDirectoryInRepo(cloneDir, params.skillId.trim());
    }

    copyImportedSkillFolder(sourceTarget, stageDir, slug);
    const stageSkillMd = path.join(stageDir, 'SKILL.md');
    let convertReport: ConvertReport | undefined;
    if (params.convertForAntigravity !== false && fs.existsSync(stageSkillMd)) {
      convertReport = convertSkillFileForAntigravity(stageSkillMd, slug, {
        rewriteAgentRefs: Boolean(params.rewriteAgentRefs),
      });
    }

    if (fs.existsSync(destDir)) {
      rmDirSafe(destDir);
    }
    copyDirSafe(stageDir, destDir, { skipGit: true });
    return {
      slug,
      filePath: path.join(destDir, 'SKILL.md'),
      ...(convertReport ? { convertReport } : {}),
    };
  } finally {
    rmDirSafe(tmpRoot);
  }
}

export function importSkillFromLocal(params: {
  sourcePath: string;
  slug?: string;
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  overwrite?: boolean;
  convertForAntigravity?: boolean;
  rewriteAgentRefs?: boolean;
}): { slug: string; filePath: string; convertReport?: ConvertReport } {
  const resolvedSrc = path.resolve(expandHome(params.sourcePath.trim()));
  if (!fs.existsSync(resolvedSrc)) {
    throw new Error(`Local skill path does not exist: ${resolvedSrc}`);
  }

  const stat = fs.statSync(resolvedSrc);
  const defaultSlug = stat.isFile()
    ? normalizeSlug(path.basename(path.dirname(resolvedSrc)))
    : normalizeSlug(path.basename(resolvedSrc));
  const slug = assertValidSlug(params.slug?.trim() || defaultSlug, 'Skill directory slug');

  const container = resolveSkillsContainer(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );
  const destDir = assertInsideRoot(path.join(container, slug), container);
  if (fs.existsSync(destDir) && !params.overwrite) {
    throw new Error(`Skill "${slug}" already exists. Enable overwrite to replace it.`);
  }

  const tempStage = `${destDir}.staging.${Date.now()}`;
  try {
    copyImportedSkillFolder(resolvedSrc, tempStage, slug);
    const stageSkillMd = path.join(tempStage, 'SKILL.md');
    let convertReport: ConvertReport | undefined;
    if (params.convertForAntigravity !== false && fs.existsSync(stageSkillMd)) {
      convertReport = convertSkillFileForAntigravity(stageSkillMd, slug, {
        rewriteAgentRefs: Boolean(params.rewriteAgentRefs),
      });
    }
    if (fs.existsSync(destDir)) {
      rmDirSafe(destDir);
    }
    copyDirSafe(tempStage, destDir, { skipGit: true });
    return {
      slug,
      filePath: path.join(destDir, 'SKILL.md'),
      ...(convertReport ? { convertReport } : {}),
    };
  } finally {
    rmDirSafe(tempStage);
  }
}

export function convertInstalledSkill(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  slug: string;
  rewriteAgentRefs?: boolean;
  dryRun?: boolean;
}): ConvertReport {
  const slug = assertValidSlug(params.slug, 'Skill directory slug');
  const container = resolveSkillsContainer(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const skillDir = assertInsideRoot(path.join(container, slug), container);
  const skillFile = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    throw new Error(`Skill "${slug}" not found.`);
  }
  return convertSkillFileForAntigravity(skillFile, slug, {
    rewriteAgentRefs: Boolean(params.rewriteAgentRefs),
    dryRun: Boolean(params.dryRun),
  });
}

export function deleteSkill(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  slug: string;
}): { slug: string } {
  const slug = assertValidSlug(params.slug, 'Skill directory slug');
  const container = resolveSkillsContainer(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );
  const skillDir = assertInsideRoot(path.join(container, slug), container);
  if (!fs.existsSync(skillDir)) {
    throw new Error(`Skill "${slug}" not found.`);
  }
  rmDirSafe(skillDir);
  return { slug };
}
