import fs from 'node:fs';
import path from 'node:path';
import { assertInsideRoot } from './paths.js';
import type { ForgePersistedState } from './types.js';

export function stripJsonc(raw: string): string {
  // First pass: strip // and /* */ comments while preserving string literals
  let noComments = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n' && raw[i] !== '\r') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    noComments += ch;
    i += 1;
  }

  // Second pass: strip trailing commas before } or ] outside strings
  let result = '';
  inString = false;
  escaped = false;
  i = 0;

  while (i < noComments.length) {
    const ch = noComments[i];

    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      i += 1;
      continue;
    }

    if (ch === ',') {
      let lookahead = i + 1;
      while (lookahead < noComments.length && /\s/.test(noComments[lookahead])) {
        lookahead += 1;
      }
      const nextToken = noComments[lookahead];
      if (nextToken === '}' || nextToken === ']') {
        i += 1;
        continue;
      }
    }

    result += ch;
    i += 1;
  }

  return result.trim();
}

export function parseJsoncString<T>(raw: string): T {
  const cleaned = stripJsonc(raw);
  return JSON.parse(cleaned) as T;
}

export function readJsonc<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return fallback;
    }
    return parseJsoncString<T>(raw);
  } catch {
    return fallback;
  }
}

export function readJsoncStrict<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  return parseJsoncString<T>(raw);
}

export function writeTextAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  writeTextAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function makeWritableRecursive(targetPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) {
    return;
  }
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(targetPath, 0o777);
    } catch {
      // ignore chmod failures on restricted entries
    }
    let children: string[] = [];
    try {
      children = fs.readdirSync(targetPath);
    } catch {
      return;
    }
    for (const child of children) {
      makeWritableRecursive(path.join(targetPath, child));
    }
  } else {
    try {
      fs.chmodSync(targetPath, 0o666);
    } catch {
      // ignore chmod failures
    }
  }
}

export function rmDirSafe(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    return;
  }
  // Windows marks .git/objects/pack/* read-only, which causes EPERM in fs.rmSync without clearing mode first.
  makeWritableRecursive(dirPath);
  fs.rmSync(dirPath, { recursive: true, force: true });
}

export function copyDirSafe(
  srcDir: string,
  destDir: string,
  options: { skipGit?: boolean } = {}
): void {
  const srcRoot = fs.realpathSync(srcDir);
  fs.mkdirSync(destDir, { recursive: true });

  const walk = (currentSrc: string, currentDest: string) => {
    fs.mkdirSync(currentDest, { recursive: true });
    const entries = fs.readdirSync(currentSrc, { withFileTypes: true });

    for (const entry of entries) {
      if (options.skipGit && entry.name === '.git') {
        continue;
      }

      const srcEntry = path.join(currentSrc, entry.name);
      const destEntry = path.join(currentDest, entry.name);

      if (entry.isSymbolicLink()) {
        try {
          const resolved = fs.realpathSync(srcEntry);
          assertInsideRoot(resolved, srcRoot, true);
          const targetStat = fs.statSync(resolved);
          if (targetStat.isDirectory()) {
            walk(resolved, destEntry);
          } else if (targetStat.isFile()) {
            fs.copyFileSync(resolved, destEntry);
          }
        } catch {
          // Skip symlinks pointing outside source directory or dangling links
        }
        continue;
      }

      if (entry.isDirectory()) {
        walk(srcEntry, destEntry);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcEntry, destEntry);
      }
    }
  };

  walk(srcRoot, destDir);
}

export function getForgeStatePath(dataDir: string): string {
  return path.join(dataDir, 'forge-state.json');
}

export function loadForgeState(dataDir: string): ForgePersistedState {
  const statePath = getForgeStatePath(dataDir);
  const loaded = readJsonc<Partial<ForgePersistedState>>(statePath, {});

  return {
    workspaces: Array.isArray(loaded.workspaces)
      ? loaded.workspaces.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
      : [],
    disabledMcp:
      loaded.disabledMcp && typeof loaded.disabledMcp === 'object' && !Array.isArray(loaded.disabledMcp)
        ? loaded.disabledMcp
        : {},
  };
}

export function saveForgeState(dataDir: string, state: ForgePersistedState): void {
  writeJsonAtomic(getForgeStatePath(dataDir), state);
}
