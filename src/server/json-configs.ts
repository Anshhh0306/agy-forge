import path from 'node:path';
import { readJsonc, writeJsonAtomic } from './fs-utils.js';
import { assertInsideRoot } from './paths.js';
import type { JsonConfigFile, JsonConfigPathEntry } from './types.js';

function sanitizeEntries(list: unknown): JsonConfigPathEntry[] {
  if (!Array.isArray(list)) return [];
  const out: JsonConfigPathEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.path !== 'string' || !raw.path.trim()) continue;
    const entry: JsonConfigPathEntry = { path: raw.path.trim() };
    if (Array.isArray(raw.include_only)) {
      const inc = raw.include_only
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim());
      if (inc.length > 0) entry.include_only = inc;
    }
    if (Array.isArray(raw.exclude)) {
      const exc = raw.exclude
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim());
      if (exc.length > 0) entry.exclude = exc;
    }
    out.push(entry);
  }
  return out;
}

export function readJsonConfig(scopeRoot: string, kind: 'plugins' | 'skills'): JsonConfigFile {
  const filePath = assertInsideRoot(path.join(scopeRoot, `${kind}.json`), scopeRoot);
  const raw = readJsonc<Partial<JsonConfigFile>>(filePath, {});
  return {
    inherits: sanitizeEntries(raw.inherits),
    entries: sanitizeEntries(raw.entries),
  };
}

export function writeJsonConfig(
  scopeRoot: string,
  kind: 'plugins' | 'skills',
  data: JsonConfigFile
): JsonConfigFile {
  const filePath = assertInsideRoot(path.join(scopeRoot, `${kind}.json`), scopeRoot);
  const clean: JsonConfigFile = {
    inherits: sanitizeEntries(data.inherits),
    entries: sanitizeEntries(data.entries),
  };
  writeJsonAtomic(filePath, clean);
  return clean;
}
