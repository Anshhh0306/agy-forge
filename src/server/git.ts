import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeSlug } from './paths.js';

const execFileAsync = promisify(execFile);

export interface ParsedGitSource {
  repoUrl: string;
  branch?: string;
  subpath?: string;
  suggestedSlug: string;
}

export function parseGitSource(
  rawUrl: string,
  explicitBranch?: string,
  explicitSubpath?: string
): ParsedGitSource {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Git repository URL is required.');
  }
  if (trimmed.startsWith('-')) {
    throw new Error('Invalid Git repository URL: cannot start with "-".');
  }
  if (/^(ext|fd)::/i.test(trimmed)) {
    throw new Error('Unsupported Git transport protocol.');
  }

  let repoUrl = trimmed;
  let detectedBranch: string | undefined;
  let detectedSubpath: string | undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid repository URL: ${trimmed}`);
    }

    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.split('/').filter(Boolean);

    if (host === 'github.com' && segments.length >= 2) {
      const owner = segments[0];
      const repo = segments[1].replace(/\.git$/i, '');
      repoUrl = `${parsed.origin}/${owner}/${repo}.git`;

      if ((segments[2] === 'tree' || segments[2] === 'blob') && segments.length >= 4) {
        detectedBranch = decodeURIComponent(segments[3]);
        if (segments.length > 4) {
          detectedSubpath = segments.slice(4).map(decodeURIComponent).join('/');
        }
      }
    } else if (host.includes('gitlab') && segments.length >= 2) {
      const dashTreeIdx = segments.findIndex((seg, idx) => seg === '-' && (segments[idx + 1] === 'tree' || segments[idx + 1] === 'blob'));
      if (dashTreeIdx >= 2 && segments.length >= dashTreeIdx + 3) {
        const repoPath = segments.slice(0, dashTreeIdx).join('/').replace(/\.git$/i, '');
        repoUrl = `${parsed.origin}/${repoPath}.git`;
        detectedBranch = decodeURIComponent(segments[dashTreeIdx + 2]);
        if (segments.length > dashTreeIdx + 3) {
          detectedSubpath = segments.slice(dashTreeIdx + 3).map(decodeURIComponent).join('/');
        }
      } else {
        const treeIdx = segments.findIndex((seg) => seg === 'tree' || seg === 'blob');
        if (treeIdx >= 2 && segments.length >= treeIdx + 2) {
          const repoPath = segments.slice(0, treeIdx).join('/').replace(/\.git$/i, '');
          repoUrl = `${parsed.origin}/${repoPath}.git`;
          detectedBranch = decodeURIComponent(segments[treeIdx + 1]);
          if (segments.length > treeIdx + 2) {
            detectedSubpath = segments.slice(treeIdx + 2).map(decodeURIComponent).join('/');
          }
        }
      }
    }
  } else if (!/^git@[^:]+:.+/.test(trimmed) && !/^ssh:\/\/.+/.test(trimmed) && !/^file:\/\/.+/.test(trimmed)) {
    throw new Error(
      'Repository URL must be an https://, http://, ssh://, or git@host:org/repo URL.'
    );
  }

  const branch = explicitBranch?.trim() || detectedBranch;
  const rawSubpath = explicitSubpath?.trim() || detectedSubpath;
  const subpath = rawSubpath ? rawSubpath.replace(/^[/\\]+|[/\\]+$/g, '') : undefined;

  if (subpath && (subpath.includes('..') || subpath.startsWith('-'))) {
    throw new Error(`Invalid repository subpath "${subpath}".`);
  }

  let slugCandidate = '';
  if (subpath) {
    const parts = subpath.split(/[\\/]/).filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (/^(SKILL\.md|plugin\.json|README\.md)$/i.test(last) && parts.length >= 2) {
      slugCandidate = parts[parts.length - 2];
    } else {
      slugCandidate = last;
    }
  }
  if (!slugCandidate) {
    const urlPath = repoUrl.replace(/\.git$/i, '').split(/[/:]/).filter(Boolean);
    slugCandidate = urlPath[urlPath.length - 1] || 'plugin';
  }

  return {
    repoUrl,
    branch,
    subpath,
    suggestedSlug: normalizeSlug(slugCandidate),
  };
}

export async function runGit(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', args, {
      cwd,
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
      windowsHide: true,
    });
    return {
      stdout: result.stdout?.toString() ?? '',
      stderr: result.stderr?.toString() ?? '',
    };
  } catch (err) {
    const error = err as Error & { stderr?: string; stdout?: string; code?: string | number };
    const detail = error.stderr?.trim() || error.stdout?.trim() || error.message;
    throw new Error(`Git command failed (git ${args.join(' ')}): ${detail}`);
  }
}

export async function checkGitAvailable(): Promise<{ available: boolean; version?: string }> {
  try {
    const { stdout } = await runGit(['--version']);
    return { available: true, version: stdout.trim() };
  } catch {
    return { available: false };
  }
}
