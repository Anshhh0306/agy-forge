import { normalizeSlug } from './paths.js';
import type {
  DiscoverMcpEnvVar,
  DiscoverMcpHeader,
  DiscoverMcpInstallOption,
  DiscoverMcpItem,
  DiscoverMcpSearchResult,
  DiscoverPluginItem,
  DiscoverPluginSearchResult,
  DiscoverSkillItem,
  DiscoverSortOption,
} from './types.js';

const USER_AGENT = 'forge-antigravity-plugin/1.0';
const FETCH_TIMEOUT_MS = 25_000;
const REGISTRY_FAST_TIMEOUT_MS = 6_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_PREVIEW_BYTES = 200 * 1024;

async function fetchWithTimeout(
  url: string,
  options: {
    headers?: Record<string, string>;
    maxBytes?: number;
    timeoutMs?: number;
  } = {}
): Promise<{ status: number; ok: boolean; headers: Headers; text: string }> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...options.headers,
      },
    });

    const limit = options.maxBytes ?? MAX_RESPONSE_BYTES;
    const lenHeader = resp.headers.get('content-length');
    if (lenHeader && Number(lenHeader) > limit) {
      throw new Error(`Remote response exceeded size limit (${limit} bytes).`);
    }

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > limit) {
      throw new Error(`Remote response exceeded size limit (${limit} bytes).`);
    }

    const text = new TextDecoder('utf-8').decode(buf);
    return {
      status: resp.status,
      ok: resp.ok,
      headers: resp.headers,
      text,
    };
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs / 1000}s: ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function mapEnvOrHeaders(
  items: unknown
): Array<{
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
}> {
  if (!Array.isArray(items)) return [];
  const out: Array<{
    name: string;
    description?: string;
    isRequired?: boolean;
    isSecret?: boolean;
    default?: string;
  }> = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.name !== 'string' || !raw.name.trim()) continue;
    out.push({
      name: raw.name.trim(),
      ...(typeof raw.description === 'string' && raw.description.trim()
        ? { description: raw.description.trim() }
        : {}),
      ...(typeof raw.isRequired === 'boolean' ? { isRequired: raw.isRequired } : {}),
      ...(typeof raw.isSecret === 'boolean' ? { isSecret: raw.isSecret } : {}),
      ...(raw.default !== undefined && raw.default !== null
        ? { default: String(raw.default) }
        : {}),
    });
  }
  return out;
}

function extractPkgArgs(rawArgs: unknown): string[] {
  if (!Array.isArray(rawArgs)) return [];
  const out: string[] = [];
  for (const arg of rawArgs) {
    if (typeof arg === 'string' && arg.trim()) {
      out.push(arg.trim());
      continue;
    }
    if (!arg || typeof arg !== 'object') continue;
    const obj = arg as Record<string, unknown>;
    const argType = typeof obj.type === 'string' ? obj.type : 'positional';
    const val =
      typeof obj.value === 'string' && obj.value.trim()
        ? obj.value.trim()
        : typeof obj.default === 'string' && obj.default.trim()
          ? obj.default.trim()
          : '';

    if (argType === 'named' && typeof obj.name === 'string' && obj.name.trim()) {
      const flag = obj.name.trim();
      out.push(flag);
      if (val) out.push(val);
    } else if (val) {
      out.push(val);
    }
  }
  return out;
}

export function convertRegistryServer(entry: Record<string, unknown>): DiscoverMcpItem | null {
  const srv =
    entry.server && typeof entry.server === 'object'
      ? (entry.server as Record<string, unknown>)
      : entry;

  if (typeof srv.name !== 'string' || !srv.name.trim()) {
    return null;
  }

  const name = srv.name.trim();
  const tailName = name.split('/').pop() || name;
  const suggestedServerName = normalizeSlug(tailName);
  const description = typeof srv.description === 'string' ? srv.description.trim() : '';
  const version = typeof srv.version === 'string' ? srv.version.trim() : '';
  const websiteUrl =
    typeof srv.websiteUrl === 'string' && /^https?:\/\//i.test(srv.websiteUrl.trim())
      ? srv.websiteUrl.trim()
      : undefined;

  let repoUrl: string | undefined;
  if (srv.repository && typeof srv.repository === 'object') {
    const repoObj = srv.repository as Record<string, unknown>;
    if (typeof repoObj.url === 'string' && /^https?:\/\//i.test(repoObj.url.trim())) {
      repoUrl = repoObj.url.trim();
    }
  }

  const installOptions: DiscoverMcpInstallOption[] = [];

  if (Array.isArray(srv.remotes)) {
    srv.remotes.forEach((rawRemote, idx) => {
      if (!rawRemote || typeof rawRemote !== 'object') return;
      const remote = rawRemote as Record<string, unknown>;
      const remoteUrl = typeof remote.url === 'string' ? remote.url.trim() : '';
      if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl)) return;

      const remoteType = typeof remote.type === 'string' ? remote.type.toLowerCase() : 'streamable-http';
      const headers = mapEnvOrHeaders(remote.headers) as DiscoverMcpHeader[];

      if (remoteType === 'sse') {
        installOptions.push({
          id: `remote-sse-bridge-${idx}`,
          label: 'SSE via mcp-remote bridge',
          transport: 'stdio',
          isLegacySse: true,
          config: {
            command: 'npx',
            args: ['-y', 'mcp-remote', remoteUrl],
          },
          envVars: [],
          headers,
        });
        installOptions.push({
          id: `remote-sse-direct-${idx}`,
          label: 'Direct SSE URL (legacy)',
          transport: 'http',
          isLegacySse: true,
          config: {
            url: remoteUrl,
          },
          envVars: [],
          headers,
        });
      } else {
        installOptions.push({
          id: `remote-http-${idx}`,
          label: 'Streamable HTTP',
          transport: 'http',
          config: {
            url: remoteUrl,
          },
          envVars: [],
          headers,
        });
      }
    });
  }

  if (Array.isArray(srv.packages)) {
    srv.packages.forEach((rawPkg, idx) => {
      if (!rawPkg || typeof rawPkg !== 'object') return;
      const pkg = rawPkg as Record<string, unknown>;
      const identifier = typeof pkg.identifier === 'string' ? pkg.identifier.trim() : '';
      if (!identifier) return;

      const registryType =
        typeof pkg.registryType === 'string' ? pkg.registryType.toLowerCase() : 'npm';
      const runtimeHint =
        typeof pkg.runtimeHint === 'string' && pkg.runtimeHint.trim()
          ? pkg.runtimeHint.trim()
          : '';
      const runtimeArgs = extractPkgArgs(pkg.runtimeArguments);
      const pkgArgs = extractPkgArgs(pkg.packageArguments);
      const envVars = mapEnvOrHeaders(pkg.environmentVariables) as DiscoverMcpEnvVar[];

      let command = runtimeHint;
      let args: string[] = [];
      let label = `${registryType} (${command || identifier})`;

      if (registryType === 'npm') {
        command = runtimeHint || 'npx';
        const hasYes = runtimeArgs.includes('-y') || runtimeArgs.includes('--yes');
        const baseRuntime = command === 'npx' && !hasYes ? ['-y', ...runtimeArgs] : runtimeArgs;
        args = [...baseRuntime, identifier, ...pkgArgs];
        label = `npm (${command})`;
      } else if (registryType === 'pypi') {
        command = runtimeHint || 'uvx';
        args = [...runtimeArgs, identifier, ...pkgArgs];
        label = `PyPI (${command})`;
      } else if (registryType === 'oci') {
        command = runtimeHint || 'docker';
        args = ['run', '-i', '--rm', ...runtimeArgs, identifier, ...pkgArgs];
        label = `Docker (${command})`;
      } else {
        command = runtimeHint || registryType;
        args = [...runtimeArgs, identifier, ...pkgArgs];
        label = `${registryType} (${command})`;
      }

      installOptions.push({
        id: `pkg-${registryType}-${idx}`,
        label,
        transport: 'stdio',
        config: {
          command,
          args,
        },
        envVars,
        headers: [],
      });
    });
  }

  return {
    id: `${name}@${version || 'latest'}`,
    name,
    suggestedServerName,
    description,
    version,
    websiteUrl,
    repoUrl,
    installOptions,
  };
}

export async function searchMcpRegistry(params: {
  query?: string;
  cursor?: string;
  limit?: number;
  timeoutMs?: number;
}): Promise<{
  servers: DiscoverMcpItem[];
  nextCursor?: string;
}> {
  const limit = Math.min(50, Math.max(1, Math.round(params.limit ?? 20)));
  const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers');
  url.searchParams.set('version', 'latest');
  url.searchParams.set('limit', String(limit));
  if (params.query?.trim()) {
    url.searchParams.set('search', params.query.trim());
  }
  if (params.cursor?.trim()) {
    url.searchParams.set('cursor', params.cursor.trim());
  }

  const resp = await fetchWithTimeout(url.toString(), { timeoutMs: params.timeoutMs });
  if (!resp.ok) {
    throw new Error(`MCP Registry returned HTTP ${resp.status}.`);
  }

  const data = JSON.parse(resp.text) as {
    servers?: Array<Record<string, unknown>>;
    metadata?: { nextCursor?: string };
  };

  const seen = new Set<string>();
  const items: DiscoverMcpItem[] = [];
  for (const rawEntry of data.servers || []) {
    const converted = convertRegistryServer(rawEntry);
    if (!converted || seen.has(converted.name)) continue;
    seen.add(converted.name);
    items.push(converted);
  }

  return {
    servers: items,
    ...(data.metadata?.nextCursor ? { nextCursor: data.metadata.nextCursor } : {}),
  };
}

export async function searchSkillsRegistry(params: {
  query?: string;
  limit?: number;
}): Promise<{
  query: string;
  count: number;
  skills: DiscoverSkillItem[];
}> {
  const effectiveQuery = params.query?.trim() || '';
  if (!effectiveQuery) {
    throw new Error('Enter a keyword to search skills.');
  }
  const limit = Math.min(40, Math.max(1, Math.round(params.limit ?? 20)));
  const url = new URL('https://skills.sh/api/search');
  url.searchParams.set('q', effectiveQuery);
  url.searchParams.set('limit', String(limit));

  const resp = await fetchWithTimeout(url.toString());
  if (!resp.ok) {
    throw new Error(`skills.sh returned HTTP ${resp.status}.`);
  }

  const data = JSON.parse(resp.text) as {
    count?: number;
    skills?: Array<{
      id?: string;
      source?: string;
      skillId?: string;
      name?: string;
      installs?: number;
    }>;
  };

  const skills: DiscoverSkillItem[] = [];
  for (const raw of data.skills || []) {
    if (!raw.source || !raw.skillId) continue;
    skills.push({
      id: raw.id || `${raw.source}/${raw.skillId}`,
      source: raw.source,
      skillId: raw.skillId,
      name: raw.name || raw.skillId,
      installs: Number(raw.installs || 0),
      repoUrl: `https://github.com/${raw.source}`,
    });
  }

  return {
    query: effectiveQuery,
    count: data.count ?? skills.length,
    skills,
  };
}

export async function previewRemoteSkill(params: {
  source: string;
  skillId: string;
  subpath?: string;
}): Promise<{ found: boolean; url?: string; content: string }> {
  const source = params.source.trim();
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)) {
    throw new Error(`Invalid GitHub repository source "${source}".`);
  }

  const skillId = params.skillId.trim();
  const candidates: string[] = [];
  if (params.subpath?.trim()) {
    const cleanSub = params.subpath.trim().replace(/^\/+|\/+$/g, '');
    if (cleanSub.toUpperCase().endsWith('SKILL.MD')) {
      candidates.push(cleanSub);
    } else {
      candidates.push(`${cleanSub}/SKILL.md`);
    }
  }
  candidates.push(
    `skills/${skillId}/SKILL.md`,
    `.agents/skills/${skillId}/SKILL.md`,
    `.claude/skills/${skillId}/SKILL.md`,
    `${skillId}/SKILL.md`,
    'SKILL.md'
  );

  const refs = ['HEAD', 'main', 'master'];
  for (const ref of refs) {
    for (const relPath of candidates) {
      const url = `https://raw.githubusercontent.com/${source}/${ref}/${relPath}`;
      try {
        const resp = await fetchWithTimeout(url, {
          headers: { Accept: 'text/plain' },
          maxBytes: MAX_SKILL_PREVIEW_BYTES,
        });
        if (resp.ok && resp.text.trim()) {
          return { found: true, url, content: resp.text };
        }
      } catch {
        // continue trying other common paths/refs
      }
    }
  }

  return { found: false, content: '' };
}

interface GithubQueryInput {
  query?: string;
  author?: string;
  nameKeyword?: string;
  minStars?: number;
  requireMcp?: boolean;
}

function buildGithubQuery(input: GithubQueryInput): string {
  const clauses: string[] = [];
  const mainQuery = input.query?.trim() || '';
  const nameKeyword = input.nameKeyword?.trim() || '';
  const rawAuthor = input.author?.trim().replace(/^@/, '') || '';
  const hasMinStars =
    typeof input.minStars === 'number' &&
    Number.isFinite(input.minStars) &&
    input.minStars > 0;

  if (!mainQuery && !nameKeyword && !rawAuthor && !hasMinStars) {
    throw new Error('Enter a search keyword, repo name, or author to search.');
  }

  if (mainQuery) {
    clauses.push(mainQuery);
  }
  if (nameKeyword) {
    clauses.push(`${nameKeyword} in:name`);
  }
  if (rawAuthor) {
    clauses.push(`user:${rawAuthor}`);
  }
  if (hasMinStars) {
    clauses.push(`stars:>=${Math.floor(input.minStars!)}`);
  }
  if (input.requireMcp && !/\bmcp\b/i.test(`${mainQuery} ${nameKeyword}`)) {
    clauses.push('mcp');
  }

  return clauses.join(' ');
}

async function executeGithubRepoSearch(params: {
  searchQuery: string;
  sort?: DiscoverSortOption;
  page?: number;
  limit?: number;
}): Promise<DiscoverPluginSearchResult> {
  const perPage = Math.min(30, Math.max(1, Math.round(params.limit ?? 18)));
  const maxPage = Math.max(1, Math.floor(1000 / perPage));
  const page = Math.min(maxPage, Math.max(1, Math.round(params.page ?? 1)));
  const sort = params.sort || 'stars_desc';

  const url = new URL('https://api.github.com/search/repositories');
  url.searchParams.set('q', params.searchQuery);
  if (sort === 'stars_desc') {
    url.searchParams.set('sort', 'stars');
    url.searchParams.set('order', 'desc');
  } else if (sort === 'stars_asc') {
    url.searchParams.set('sort', 'stars');
    url.searchParams.set('order', 'asc');
  } else if (sort === 'updated_desc') {
    url.searchParams.set('sort', 'updated');
    url.searchParams.set('order', 'desc');
  }
  url.searchParams.set('per_page', String(perPage));
  url.searchParams.set('page', String(page));

  const resp = await fetchWithTimeout(url.toString(), {
    headers: { Accept: 'application/vnd.github+json' },
  });

  if (resp.status === 403 || resp.status === 429) {
    throw new Error(
      'GitHub Search API rate limit reached for unauthenticated requests. Wait a minute and try again, or paste a direct Git repo URL in the Plugins tab.'
    );
  }
  if (!resp.ok) {
    throw new Error(`GitHub Search API returned HTTP ${resp.status}.`);
  }

  const data = JSON.parse(resp.text) as {
    total_count?: number;
    items?: Array<{
      id?: number;
      full_name?: string;
      name?: string;
      description?: string | null;
      stargazers_count?: number;
      html_url?: string;
      default_branch?: string;
      topics?: string[];
      updated_at?: string;
    }>;
  };

  const plugins: DiscoverPluginItem[] = (data.items || [])
    .filter((item) => item.full_name && item.name && item.html_url)
    .map((item) => ({
      id: String(item.id ?? item.full_name),
      fullName: item.full_name!,
      name: item.name!,
      suggestedDir: normalizeSlug(item.name!),
      description: item.description?.trim() || '',
      stars: Number(item.stargazers_count || 0),
      url: item.html_url!,
      defaultBranch: item.default_branch || 'main',
      topics: Array.isArray(item.topics) ? item.topics.slice(0, 6) : [],
      updatedAt: item.updated_at || '',
    }));

  const totalCount = Number(data.total_count ?? plugins.length);
  const totalPages =
    totalCount === 0 ? 0 : Math.min(maxPage, Math.ceil(totalCount / perPage));

  return {
    plugins,
    page,
    perPage,
    totalCount,
    totalPages,
  };
}

export async function searchGithubPlugins(params: {
  query?: string;
  author?: string;
  nameKeyword?: string;
  minStars?: number;
  sort?: DiscoverSortOption;
  page?: number;
  limit?: number;
}): Promise<DiscoverPluginSearchResult> {
  const searchQuery = buildGithubQuery({
    query: params.query,
    author: params.author,
    nameKeyword: params.nameKeyword,
    minStars: params.minStars,
    requireMcp: false,
  });

  return executeGithubRepoSearch({
    searchQuery,
    sort: params.sort ?? 'stars_desc',
    page: params.page,
    limit: params.limit ?? 18,
  });
}

function normalizeRepoUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  return rawUrl
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
}

export async function searchMcpAll(params: {
  query?: string;
  author?: string;
  nameKeyword?: string;
  minStars?: number;
  sort?: DiscoverSortOption;
  page?: number;
  limit?: number;
}): Promise<DiscoverMcpSearchResult> {
  const searchQuery = buildGithubQuery({
    query: params.query,
    author: params.author,
    nameKeyword: params.nameKeyword,
    minStars: params.minStars,
    requireMcp: true,
  });

  const perPage = Math.min(30, Math.max(1, Math.round(params.limit ?? 18)));
  const page = Math.max(1, Math.round(params.page ?? 1));
  const shouldQueryRegistry =
    page === 1 && !params.author?.trim() && !(params.minStars && params.minStars > 0);
  const registryTerm = params.query?.trim() || params.nameKeyword?.trim() || '';

  const [ghRes, regRes] = await Promise.allSettled([
    executeGithubRepoSearch({
      searchQuery,
      sort: params.sort ?? 'stars_desc',
      page,
      limit: perPage,
    }),
    shouldQueryRegistry
      ? searchMcpRegistry({
          query: registryTerm || undefined,
          limit: 8,
          timeoutMs: REGISTRY_FAST_TIMEOUT_MS,
        })
      : Promise.resolve({ servers: [] as DiscoverMcpItem[] }),
  ]);

  let servers: DiscoverMcpItem[] = [];
  let registryAvailable = false;

  if (regRes.status === 'fulfilled' && shouldQueryRegistry) {
    servers = regRes.value.servers;
    registryAvailable = true;
  }

  if (ghRes.status === 'rejected') {
    if (servers.length > 0) {
      return {
        servers,
        githubRepos: [],
        page,
        perPage,
        totalCount: servers.length,
        totalPages: 1,
        registryAvailable,
      };
    }
    throw ghRes.reason instanceof Error ? ghRes.reason : new Error(String(ghRes.reason));
  }

  const seenRepoUrls = new Set(
    servers.map((s) => normalizeRepoUrl(s.repoUrl)).filter(Boolean)
  );
  const githubRepos = ghRes.value.plugins.filter(
    (r) => !seenRepoUrls.has(normalizeRepoUrl(r.url))
  );

  return {
    servers,
    githubRepos,
    page: ghRes.value.page,
    perPage: ghRes.value.perPage,
    totalCount: ghRes.value.totalCount,
    totalPages: ghRes.value.totalPages,
    registryAvailable,
  };
}
