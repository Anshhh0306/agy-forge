import React, { useCallback, useMemo, useState } from 'react';
import type {
  ConvertReport,
  DiscoverMcpEnvVar,
  DiscoverMcpHeader,
  DiscoverMcpInstallOption,
  DiscoverMcpItem,
  DiscoverMcpSearchResult,
  DiscoverPluginItem,
  DiscoverPluginSearchResult,
  DiscoverSkillItem,
  DiscoverSortOption,
  ForgeStateResponse,
  McpServerConfig,
  PluginRuntimeHealth,
  PrebuiltMcpOption,
} from '../../server/types';
import { forgeBridge } from '../api';
import {
  ConvertIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  SearchIcon,
  StarIcon,
} from '../components/Icons';
import {
  Drawer,
  EmptyState,
  healthStatusLabel,
  Modal,
  RuntimeHealthBanner,
  TargetSelector,
} from '../components/Shared';

interface ViewProps {
  state: ForgeStateResponse;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

type DiscoverSubTab = 'mcp' | 'plugins' | 'skills';

interface AdvancedFilters {
  author: string;
  nameKeyword: string;
  minStars: string;
  sort: DiscoverSortOption;
}

const DEFAULT_FILTERS: AdvancedFilters = {
  author: '',
  nameKeyword: '',
  minStars: '',
  sort: 'stars_desc',
};

function countActiveFilters(filters: AdvancedFilters): number {
  let n = 0;
  if (filters.author.trim()) n += 1;
  if (filters.nameKeyword.trim()) n += 1;
  if (filters.minStars.trim()) n += 1;
  if (filters.sort !== 'stars_desc') n += 1;
  return n;
}

function buildPageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set<number>([1, total, current - 1, current, current + 1]);
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: Array<number | 'ellipsis'> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
      out.push('ellipsis');
    }
    out.push(sorted[i]);
  }
  return out;
}

const AdvancedSearchPanel: React.FC<{
  filters: AdvancedFilters;
  onChange: (next: AdvancedFilters) => void;
  onReset: () => void;
  onApply: () => void;
  loading: boolean;
}> = ({ filters, onChange, onReset, onApply, loading }) => (
  <div className="advanced-panel">
    <div className="advanced-grid">
      <div className="field">
        <label>Author / Owner</label>
        <input
          className="input"
          placeholder="Username or organization"
          value={filters.author}
          onChange={(e) => onChange({ ...filters, author: e.target.value })}
        />
      </div>
      <div className="field">
        <label>Name Contains</label>
        <input
          className="input"
          placeholder="Keyword in repository name"
          value={filters.nameKeyword}
          onChange={(e) => onChange({ ...filters, nameKeyword: e.target.value })}
        />
      </div>
      <div className="field">
        <label>Sort By</label>
        <select
          className="select"
          value={filters.sort}
          onChange={(e) =>
            onChange({ ...filters, sort: e.target.value as DiscoverSortOption })
          }
        >
          <option value="stars_desc">Stars: High → Low</option>
          <option value="best_match">Best Match</option>
          <option value="stars_asc">Stars: Low → High</option>
          <option value="updated_desc">Recently Updated</option>
        </select>
      </div>
      <div className="field">
        <label>Min Stars</label>
        <input
          className="input"
          type="number"
          min={0}
          placeholder="e.g. 50"
          value={filters.minStars}
          onChange={(e) => onChange({ ...filters, minStars: e.target.value })}
        />
      </div>
    </div>
    <div className="advanced-actions">
      <button type="button" className="btn btn-ghost btn-sm" onClick={onReset}>
        Reset Filters
      </button>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={loading}
        onClick={onApply}
      >
        {loading ? 'Searching...' : 'Apply & Search'}
      </button>
    </div>
  </div>
);

const PaginationBar: React.FC<{
  page: number;
  totalPages: number;
  totalCount: number;
  loading: boolean;
  onPageChange: (nextPage: number) => void;
}> = ({ page, totalPages, totalCount, loading, onPageChange }) => {
  if (totalPages <= 1) return null;
  const pageItems = buildPageNumbers(page, totalPages);

  return (
    <div className="pagination-bar">
      <span className="field-hint">
        Page {page} of {totalPages} · {totalCount.toLocaleString()} results
      </span>
      <div className="pagination-pages">
        <button
          type="button"
          className="page-btn"
          disabled={loading || page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          ← Prev
        </button>
        {pageItems.map((item, idx) =>
          item === 'ellipsis' ? (
            <span className="page-ellipsis" key={`e-${idx}`}>
              …
            </span>
          ) : (
            <button
              type="button"
              key={item}
              className={`page-btn ${item === page ? 'active' : ''}`}
              disabled={loading || item === page}
              onClick={() => onPageChange(item)}
            >
              {item}
            </button>
          )
        )}
        <button
          type="button"
          className="page-btn"
          disabled={loading || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next →
        </button>
      </div>
    </div>
  );
};

function formatCompactCount(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

export const DiscoverView: React.FC<ViewProps> = ({ state, onRefresh, notify }) => {
  const [subTab, setSubTab] = useState<DiscoverSubTab>('mcp');
  const canOpenLinks = forgeBridge.canOpenLinks();

  // MCP (GitHub + Official Registry) state
  const [mcpQuery, setMcpQuery] = useState('');
  const [mcpFilters, setMcpFilters] = useState<AdvancedFilters>({ ...DEFAULT_FILTERS });
  const [mcpAdvOpen, setMcpAdvOpen] = useState(false);
  const [mcpServers, setMcpServers] = useState<DiscoverMcpItem[]>([]);
  const [mcpGithubRepos, setMcpGithubRepos] = useState<DiscoverPluginItem[]>([]);
  const [mcpPage, setMcpPage] = useState(1);
  const [mcpTotalPages, setMcpTotalPages] = useState(0);
  const [mcpTotalCount, setMcpTotalCount] = useState(0);
  const [mcpRegistryAvailable, setMcpRegistryAvailable] = useState(false);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpSearched, setMcpSearched] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);

  // GitHub Plugins state
  const [pluginQuery, setPluginQuery] = useState('');
  const [pluginFilters, setPluginFilters] = useState<AdvancedFilters>({ ...DEFAULT_FILTERS });
  const [pluginAdvOpen, setPluginAdvOpen] = useState(false);
  const [pluginsList, setPluginsList] = useState<DiscoverPluginItem[]>([]);
  const [pluginPage, setPluginPage] = useState(1);
  const [pluginTotalPages, setPluginTotalPages] = useState(0);
  const [pluginTotalCount, setPluginTotalCount] = useState(0);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [pluginsSearched, setPluginsSearched] = useState(false);
  const [pluginsError, setPluginsError] = useState<string | null>(null);

  // skills.sh state
  const [skillQuery, setSkillQuery] = useState('');
  const [skillsList, setSkillsList] = useState<DiscoverSkillItem[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsSearched, setSkillsSearched] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);

  // Install Modals & Preview Drawers
  const [busy, setBusy] = useState(false);
  const [installHealthNotice, setInstallHealthNotice] = useState<{
    title: string;
    reasons: string[];
    suggestedCommand?: string;
    workingDir?: string;
    prebuiltOption?: PrebuiltMcpOption;
    pluginDir?: string;
  } | null>(null);

  // MCP Install Modal
  const [installMcpDraft, setInstallMcpDraft] = useState<{
    title: string;
    options: DiscoverMcpInstallOption[];
    selectedOptionId: string;
    serverName: string;
    target: 'scope' | 'plugin';
    pluginDir: string;
    command: string;
    argsText: string;
    url: string;
    envValues: Record<string, string>;
    headerValues: Record<string, string>;
    envHints: DiscoverMcpEnvVar[];
    headerHints: DiscoverMcpHeader[];
  } | null>(null);

  // Plugin Install Modal
  const [installPluginDraft, setInstallPluginDraft] = useState<{
    title: string;
    url: string;
    branch: string;
    subpath: string;
    dirName: string;
    overwrite: boolean;
    convertForAntigravity: boolean;
    rewriteAgentRefs: boolean;
  } | null>(null);

  // Skill Install Modal
  const [installSkillDraft, setInstallSkillDraft] = useState<{
    title: string;
    url: string;
    branch: string;
    subpath: string;
    skillId: string;
    slug: string;
    target: 'scope' | 'plugin';
    pluginDir: string;
    overwrite: boolean;
    convertForAntigravity: boolean;
    rewriteAgentRefs: boolean;
  } | null>(null);

  // Skill Preview Drawer
  const [previewSkill, setPreviewSkill] = useState<{
    item: DiscoverSkillItem;
    loading: boolean;
    found: boolean;
    url?: string;
    content: string;
    error?: string;
  } | null>(null);

  const userPlugins = useMemo(
    () => state.plugins.filter((p) => !p.isBuiltin),
    [state.plugins]
  );

  const scopeArgs = {
    scope: state.scope,
    workspacePath: state.activeWorkspace,
  };

  // Fetchers
  const runMcpSearch = useCallback(
    async (query: string, filters: AdvancedFilters, page = 1) => {
      setMcpLoading(true);
      setMcpError(null);
      try {
        const minStarsNum = filters.minStars.trim() ? Number(filters.minStars) : undefined;
        const res = await forgeBridge.callTool<DiscoverMcpSearchResult>('forge_discover_mcp', {
          query: query.trim() || undefined,
          author: filters.author.trim() || undefined,
          nameKeyword: filters.nameKeyword.trim() || undefined,
          minStars:
            typeof minStarsNum === 'number' && Number.isFinite(minStarsNum) && minStarsNum > 0
              ? Math.floor(minStarsNum)
              : undefined,
          sort: filters.sort,
          page,
          limit: 18,
        });
        setMcpServers(res.servers || []);
        setMcpGithubRepos(res.githubRepos || []);
        setMcpPage(res.page || page);
        setMcpTotalPages(res.totalPages || 0);
        setMcpTotalCount(res.totalCount || 0);
        setMcpRegistryAvailable(Boolean(res.registryAvailable));
        setMcpSearched(true);
        if (page > 1) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } catch (err) {
        setMcpError((err as Error).message);
      } finally {
        setMcpLoading(false);
      }
    },
    []
  );

  const runPluginSearch = useCallback(
    async (query: string, filters: AdvancedFilters, page = 1) => {
      setPluginsLoading(true);
      setPluginsError(null);
      try {
        const minStarsNum = filters.minStars.trim() ? Number(filters.minStars) : undefined;
        const res = await forgeBridge.callTool<DiscoverPluginSearchResult>(
          'forge_discover_plugins',
          {
            query: query.trim() || undefined,
            author: filters.author.trim() || undefined,
            nameKeyword: filters.nameKeyword.trim() || undefined,
            minStars:
              typeof minStarsNum === 'number' && Number.isFinite(minStarsNum) && minStarsNum > 0
                ? Math.floor(minStarsNum)
                : undefined,
            sort: filters.sort,
            page,
            limit: 18,
          }
        );
        setPluginsList(res.plugins || []);
        setPluginPage(res.page || page);
        setPluginTotalPages(res.totalPages || 0);
        setPluginTotalCount(res.totalCount || 0);
        setPluginsSearched(true);
        if (page > 1) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } catch (err) {
        setPluginsError((err as Error).message);
      } finally {
        setPluginsLoading(false);
      }
    },
    []
  );

  const runSkillSearch = useCallback(async (query: string) => {
    setSkillsLoading(true);
    setSkillsError(null);
    try {
      const res = await forgeBridge.callTool<{ skills: DiscoverSkillItem[] }>(
        'forge_discover_skills',
        {
          query: query.trim(),
          limit: 24,
        }
      );
      setSkillsList(res.skills || []);
      setSkillsSearched(true);
    } catch (err) {
      setSkillsError((err as Error).message);
    } finally {
      setSkillsLoading(false);
    }
  }, []);

  const handleOpenLink = async (url?: string) => {
    if (!url) return;
    const opened = await forgeBridge.openExternalLink(url);
    if (!opened) {
      notify('info', `URL: ${url}`);
    }
  };

  // Prepare MCP install modal from registry item
  const openMcpInstallFromItem = (item: DiscoverMcpItem) => {
    const firstOpt = item.installOptions[0] || {
      id: 'custom',
      label: 'Custom Config',
      transport: 'stdio' as const,
      config: { command: 'npx', args: ['-y', item.suggestedServerName] },
      envVars: [],
      headers: [],
    };
    const envValues: Record<string, string> = {};
    for (const ev of firstOpt.envVars) {
      envValues[ev.name] = ev.default ?? '';
    }
    const headerValues: Record<string, string> = {};
    for (const hd of firstOpt.headers) {
      headerValues[hd.name] = hd.default ?? '';
    }

    setInstallMcpDraft({
      title: item.name,
      options: item.installOptions.length > 0 ? item.installOptions : [firstOpt],
      selectedOptionId: firstOpt.id,
      serverName: item.suggestedServerName,
      target: 'scope',
      pluginDir: '',
      command: firstOpt.config.command || '',
      argsText: (firstOpt.config.args || []).join('\n'),
      url: firstOpt.config.url || firstOpt.config.serverUrl || '',
      envValues,
      headerValues,
      envHints: firstOpt.envVars,
      headerHints: firstOpt.headers,
    });
  };

  const openGithubMcpInstall = (repo: DiscoverPluginItem) => {
    const defaultOpt: DiscoverMcpInstallOption = {
      id: 'github-mcp-npx',
      label: 'Stdio',
      transport: 'stdio',
      config: { command: 'npx', args: ['-y', repo.name] },
      envVars: [],
      headers: [],
    };
    setInstallMcpDraft({
      title: repo.fullName,
      options: [
        defaultOpt,
        {
          id: 'github-mcp-http',
          label: 'Streamable HTTP',
          transport: 'http',
          config: { url: 'http://localhost:3000/mcp' },
          envVars: [],
          headers: [],
        },
      ],
      selectedOptionId: defaultOpt.id,
      serverName: repo.suggestedDir,
      target: 'scope',
      pluginDir: '',
      command: 'npx',
      argsText: `-y\n${repo.name}`,
      url: 'http://localhost:3000/mcp',
      envValues: {},
      headerValues: {},
      envHints: [],
      headerHints: [],
    });
  };

  const switchMcpOption = (optionId: string) => {
    if (!installMcpDraft) return;
    const opt = installMcpDraft.options.find((o) => o.id === optionId);
    if (!opt) return;

    const envValues: Record<string, string> = {};
    for (const ev of opt.envVars) {
      envValues[ev.name] = installMcpDraft.envValues[ev.name] ?? ev.default ?? '';
    }
    const headerValues: Record<string, string> = {};
    for (const hd of opt.headers) {
      headerValues[hd.name] = installMcpDraft.headerValues[hd.name] ?? hd.default ?? '';
    }

    setInstallMcpDraft({
      ...installMcpDraft,
      selectedOptionId: opt.id,
      command: opt.config.command || '',
      argsText: (opt.config.args || []).join('\n'),
      url: opt.config.url || opt.config.serverUrl || '',
      envValues,
      headerValues,
      envHints: opt.envVars,
      headerHints: opt.headers,
    });
  };

  const handleConfirmMcpInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!installMcpDraft) return;
    const selectedOpt =
      installMcpDraft.options.find((o) => o.id === installMcpDraft.selectedOptionId) ||
      installMcpDraft.options[0];

    setBusy(true);
    try {
      const envEntries = Object.entries(installMcpDraft.envValues).filter(
        ([, v]) => v.trim().length > 0
      );
      const headerEntries = Object.entries(installMcpDraft.headerValues).filter(
        ([, v]) => v.trim().length > 0
      );

      const config: McpServerConfig =
        selectedOpt.transport === 'http'
          ? {
              url: installMcpDraft.url.trim(),
              ...(headerEntries.length > 0
                ? { headers: Object.fromEntries(headerEntries) }
                : {}),
            }
          : {
              command: installMcpDraft.command.trim(),
              ...(installMcpDraft.argsText.trim()
                ? {
                    args: installMcpDraft.argsText
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  }
                : {}),
              ...(envEntries.length > 0
                ? { env: Object.fromEntries(envEntries) }
                : {}),
            };

      const res = await forgeBridge.callTool<{ name: string; legacySseWarning?: boolean }>(
        'forge_save_mcp',
        {
          ...scopeArgs,
          target: installMcpDraft.target,
          pluginDir:
            installMcpDraft.target === 'plugin' ? installMcpDraft.pluginDir : undefined,
          name: installMcpDraft.serverName,
          config,
        }
      );

      notify('success', `Installed MCP server "${res.name}" into mcp_config.json.`);
      if (res.legacySseWarning) {
        notify(
          'info',
          'Heads up: this endpoint uses /sse. Antigravity prefers Streamable HTTP (/mcp) or the mcp-remote stdio bridge.'
        );
      }
      setInstallMcpDraft(null);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPluginInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!installPluginDraft) return;
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        dir: string;
        path?: string;
        convertReport?: ConvertReport;
        health?: PluginRuntimeHealth;
      }>('forge_install_plugin_git', {
        ...scopeArgs,
        url: installPluginDraft.url,
        branch: installPluginDraft.branch.trim() || undefined,
        subpath: installPluginDraft.subpath.trim() || undefined,
        dirName: installPluginDraft.dirName.trim() || undefined,
        overwrite: installPluginDraft.overwrite,
        convertForAntigravity: installPluginDraft.convertForAntigravity,
        convertOptions: installPluginDraft.convertForAntigravity
          ? { rewriteAgentRefs: installPluginDraft.rewriteAgentRefs }
          : undefined,
      });

      if (res.health && res.health.status !== 'healthy') {
        const label = healthStatusLabel(res.health.status);
        setInstallHealthNotice({
          title: `Installed "${res.dir}" — ${label}`,
          reasons: res.health.issues.map((i) => i.reason),
          suggestedCommand: res.health.suggestedCommand,
          workingDir: res.health.workingDir,
          prebuiltOption: res.health.prebuiltOption,
          pluginDir: res.dir,
        });
        notify(
          'info',
          res.health.status === 'platform_warning'
            ? `Installed "${res.dir}" with Windows compatibility warnings (see banner).`
            : `Installed "${res.dir}", but local setup is required before its MCP server can start.`
        );
      } else {
        setInstallHealthNotice(null);
        notify(
          'success',
          res.convertReport
            ? `Installed plugin "${res.dir}" (${res.convertReport.summary})`
            : `Installed plugin "${res.dir}" directly from Git.`
        );
      }
      setInstallPluginDraft(null);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSkillInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!installSkillDraft) return;
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{ slug: string; convertReport?: ConvertReport }>(
        'forge_import_skill_git',
        {
          ...scopeArgs,
          url: installSkillDraft.url,
          branch: installSkillDraft.branch.trim() || undefined,
          subpath: installSkillDraft.subpath.trim() || undefined,
          skillId: installSkillDraft.skillId.trim() || undefined,
          slug: installSkillDraft.slug.trim() || undefined,
          target: installSkillDraft.target,
          pluginDir:
            installSkillDraft.target === 'plugin' ? installSkillDraft.pluginDir : undefined,
          overwrite: installSkillDraft.overwrite,
          convertForAntigravity: installSkillDraft.convertForAntigravity,
          rewriteAgentRefs: installSkillDraft.convertForAntigravity
            ? installSkillDraft.rewriteAgentRefs
            : false,
        }
      );
      notify(
        'success',
        res.convertReport
          ? `Installed skill "${res.slug}" (${res.convertReport.summary})`
          : `Installed skill "${res.slug}".`
      );
      setInstallSkillDraft(null);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewSkill = async (item: DiscoverSkillItem) => {
    setPreviewSkill({
      item,
      loading: true,
      found: false,
      content: '',
    });
    try {
      const res = await forgeBridge.callTool<{
        found: boolean;
        url?: string;
        content: string;
      }>('forge_preview_remote_skill', {
        source: item.source,
        skillId: item.skillId,
      });
      setPreviewSkill({
        item,
        loading: false,
        found: res.found,
        url: res.url,
        content: res.content,
      });
    } catch (err) {
      setPreviewSkill({
        item,
        loading: false,
        found: false,
        content: '',
        error: (err as Error).message,
      });
    }
  };

  return (
    <div className="card-stack">
      <div className="section-toolbar">
        <div className="filter-pills">
          <button
            className={`filter-pill ${subTab === 'mcp' ? 'active' : ''}`}
            onClick={() => setSubTab('mcp')}
          >
            MCP
          </button>
          <button
            className={`filter-pill ${subTab === 'plugins' ? 'active' : ''}`}
            onClick={() => setSubTab('plugins')}
          >
            Plugins (GitHub)
          </button>
          <button
            className={`filter-pill ${subTab === 'skills' ? 'active' : ''}`}
            onClick={() => setSubTab('skills')}
          >
            Skills (skills.sh)
          </button>
        </div>

        <span className="field-hint">Public searches run locally with 0 AI tokens</span>
      </div>

      {installHealthNotice && (
        <RuntimeHealthBanner
          title={installHealthNotice.title}
          reasons={installHealthNotice.reasons}
          suggestedCommand={installHealthNotice.suggestedCommand}
          workingDir={installHealthNotice.workingDir}
          prebuiltOption={installHealthNotice.prebuiltOption}
          pluginDir={installHealthNotice.pluginDir}
          scopeArgs={scopeArgs}
          onPrebuiltApplied={async () => {
            setInstallHealthNotice(null);
            await onRefresh();
          }}
          onNotify={notify}
          onDismiss={() => setInstallHealthNotice(null)}
        />
      )}

      {/* 1. MCP SEARCH */}
      {subTab === 'mcp' && (
        <div className="card-stack">
          <form
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(e) => {
              e.preventDefault();
              void runMcpSearch(mcpQuery, mcpFilters, 1);
            }}
          >
            <div className="search-box" style={{ maxWidth: 'none', flex: 1 }}>
              <SearchIcon />
              <input
                placeholder="Search MCP servers or repositories..."
                value={mcpQuery}
                onChange={(e) => setMcpQuery(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setMcpAdvOpen((v) => !v)}
            >
              Advanced {mcpAdvOpen ? '▴' : '▾'}
              {countActiveFilters(mcpFilters) > 0 && (
                <span className="badge badge-info">{countActiveFilters(mcpFilters)}</span>
              )}
            </button>
            <button className="btn btn-primary" type="submit" disabled={mcpLoading}>
              {mcpLoading ? 'Searching...' : 'Search'}
            </button>
          </form>

          {mcpAdvOpen && (
            <AdvancedSearchPanel
              filters={mcpFilters}
              onChange={setMcpFilters}
              onReset={() => setMcpFilters({ ...DEFAULT_FILTERS })}
              onApply={() => void runMcpSearch(mcpQuery, mcpFilters, 1)}
              loading={mcpLoading}
            />
          )}

          {mcpError && <div className="banner banner-danger">{mcpError}</div>}

          {!mcpSearched && !mcpLoading ? (
            <EmptyState
              title="Search MCP Servers"
              description="Enter a keyword above or open Advanced Search to filter by author, repository name, stars, and sort order."
            />
          ) : mcpServers.length === 0 && mcpGithubRepos.length === 0 && !mcpLoading ? (
            <EmptyState
              title="No MCP servers or repositories matched"
              description="Try another keyword or adjust your Advanced Search filters."
            />
          ) : (
            <>
              {mcpSearched && (
                <div className="results-summary">
                  <span>
                    {mcpRegistryAvailable
                      ? 'Official MCP Registry + GitHub MCP results'
                      : 'GitHub MCP results'}
                  </span>
                  {mcpTotalCount > 0 && (
                    <span>
                      Page {mcpPage} of {Math.max(1, mcpTotalPages)} ·{' '}
                      {mcpTotalCount.toLocaleString()} matches
                    </span>
                  )}
                </div>
              )}

              <div className="card-grid">
                {mcpServers.map((srv) => (
                  <div className="card" key={srv.id}>
                    <div className="card-header">
                      <div className="card-title-group">
                        <div className="card-title">
                          <span>{srv.suggestedServerName}</span>
                          <span className="badge badge-info">MCP Registry</span>
                          {srv.version && <span className="badge">v{srv.version}</span>}
                        </div>
                        <div className="card-sub">{srv.name}</div>
                      </div>
                    </div>

                    <div className="card-desc">
                      {srv.description || 'No description provided in registry.'}
                    </div>

                    <div className="card-meta">
                      {srv.installOptions.slice(0, 3).map((opt) => (
                        <span
                          key={opt.id}
                          className={`badge ${opt.isLegacySse ? 'badge-warning' : 'badge-info'}`}
                        >
                          {opt.label}
                        </span>
                      ))}
                      {srv.installOptions.length === 0 && (
                        <span className="badge">Metadata only</span>
                      )}
                    </div>

                    <div className="card-footer">
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => openMcpInstallFromItem(srv)}
                      >
                        <DownloadIcon />
                        Configure &amp; Install
                      </button>
                      {(srv.repoUrl || srv.websiteUrl) && (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleOpenLink(srv.repoUrl || srv.websiteUrl)}
                          title={canOpenLinks ? 'Open repository/website' : srv.repoUrl || srv.websiteUrl}
                        >
                          <ExternalLinkIcon />
                          Docs
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                {mcpGithubRepos.map((repo) => (
                  <div className="card" key={`gh-mcp-${repo.id}`}>
                    <div className="card-header">
                      <div className="card-title-group">
                        <div className="card-title">
                          <span>{repo.name}</span>
                          <span className="badge">GitHub</span>
                          <span className="badge badge-info">
                            <StarIcon />
                            {formatCompactCount(repo.stars)}
                          </span>
                        </div>
                        <div className="card-sub">{repo.fullName}</div>
                      </div>
                    </div>

                    <div className="card-desc">
                      {repo.description || 'No repository description.'}
                    </div>

                    {repo.topics.length > 0 && (
                      <div className="card-meta">
                        {repo.topics.slice(0, 4).map((t) => (
                          <span className="badge" key={t}>
                            {t}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="card-footer">
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => openGithubMcpInstall(repo)}
                        >
                          <DownloadIcon />
                          Add MCP Config
                        </button>
                        <button
                          className="btn btn-sm"
                          disabled={!state.git.available}
                          onClick={() =>
                            setInstallPluginDraft({
                              title: repo.fullName,
                              url: repo.url,
                              branch: '',
                              subpath: '',
                              dirName: repo.suggestedDir,
                              overwrite: false,
                              convertForAntigravity: true,
                              rewriteAgentRefs: false,
                            })
                          }
                        >
                          Install as Plugin
                        </button>
                      </div>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleOpenLink(repo.url)}
                      >
                        <ExternalLinkIcon />
                        GitHub
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <PaginationBar
                page={mcpPage}
                totalPages={mcpTotalPages}
                totalCount={mcpTotalCount}
                loading={mcpLoading}
                onPageChange={(nextPage) => void runMcpSearch(mcpQuery, mcpFilters, nextPage)}
              />
            </>
          )}
        </div>
      )}

      {/* 2. GITHUB PLUGINS */}
      {subTab === 'plugins' && (
        <div className="card-stack">
          <form
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(e) => {
              e.preventDefault();
              void runPluginSearch(pluginQuery, pluginFilters, 1);
            }}
          >
            <div className="search-box" style={{ maxWidth: 'none', flex: 1 }}>
              <SearchIcon />
              <input
                placeholder="Search GitHub repositories..."
                value={pluginQuery}
                onChange={(e) => setPluginQuery(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setPluginAdvOpen((v) => !v)}
            >
              Advanced {pluginAdvOpen ? '▴' : '▾'}
              {countActiveFilters(pluginFilters) > 0 && (
                <span className="badge badge-info">{countActiveFilters(pluginFilters)}</span>
              )}
            </button>
            <button className="btn btn-primary" type="submit" disabled={pluginsLoading}>
              {pluginsLoading ? 'Searching...' : 'Search'}
            </button>
          </form>

          {pluginAdvOpen && (
            <AdvancedSearchPanel
              filters={pluginFilters}
              onChange={setPluginFilters}
              onReset={() => setPluginFilters({ ...DEFAULT_FILTERS })}
              onApply={() => void runPluginSearch(pluginQuery, pluginFilters, 1)}
              loading={pluginsLoading}
            />
          )}

          {pluginsError && <div className="banner banner-warning">{pluginsError}</div>}

          {!pluginsSearched && !pluginsLoading ? (
            <EmptyState
              title="Search GitHub Plugins & Repositories"
              description="Type a keyword or open Advanced Search to search by author, name, minimum stars, and sort order."
            />
          ) : pluginsList.length === 0 && !pluginsLoading ? (
            <EmptyState
              title="No GitHub repositories matched"
              description="Try different keywords or adjust your Advanced Search filters."
            />
          ) : (
            <>
              {pluginsSearched && pluginTotalCount > 0 && (
                <div className="results-summary">
                  <span>GitHub Repositories</span>
                  <span>
                    Page {pluginPage} of {Math.max(1, pluginTotalPages)} ·{' '}
                    {pluginTotalCount.toLocaleString()} matches
                  </span>
                </div>
              )}

              <div className="card-grid">
                {pluginsList.map((repo) => (
                  <div className="card" key={repo.id}>
                    <div className="card-header">
                      <div className="card-title-group">
                        <div className="card-title">
                          <span>{repo.name}</span>
                          <span className="badge badge-info">
                            <StarIcon />
                            {formatCompactCount(repo.stars)}
                          </span>
                        </div>
                        <div className="card-sub">{repo.fullName}</div>
                      </div>
                    </div>

                    <div className="card-desc">
                      {repo.description || 'No repository description.'}
                    </div>

                    {repo.topics.length > 0 && (
                      <div className="card-meta">
                        {repo.topics.slice(0, 5).map((t) => (
                          <span className="badge" key={t}>
                            {t}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="card-footer">
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={!state.git.available}
                        onClick={() =>
                          setInstallPluginDraft({
                            title: repo.fullName,
                            url: repo.url,
                            branch: '',
                            subpath: '',
                            dirName: repo.suggestedDir,
                            overwrite: false,
                            convertForAntigravity: true,
                            rewriteAgentRefs: false,
                          })
                        }
                      >
                        <DownloadIcon />
                        Install Plugin
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleOpenLink(repo.url)}
                      >
                        <ExternalLinkIcon />
                        GitHub
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <PaginationBar
                page={pluginPage}
                totalPages={pluginTotalPages}
                totalCount={pluginTotalCount}
                loading={pluginsLoading}
                onPageChange={(nextPage) =>
                  void runPluginSearch(pluginQuery, pluginFilters, nextPage)
                }
              />
            </>
          )}
        </div>
      )}

      {/* 3. SKILLS.SH REGISTRY */}
      {subTab === 'skills' && (
        <div className="card-stack">
          <form
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(e) => {
              e.preventDefault();
              void runSkillSearch(skillQuery);
            }}
          >
            <div className="search-box" style={{ maxWidth: 'none', flex: 1 }}>
              <SearchIcon />
              <input
                placeholder="Search agent skills..."
                value={skillQuery}
                onChange={(e) => setSkillQuery(e.target.value)}
              />
            </div>
            <button className="btn btn-primary" type="submit" disabled={skillsLoading}>
              {skillsLoading ? 'Searching...' : 'Search'}
            </button>
          </form>

          {skillsError && <div className="banner banner-danger">{skillsError}</div>}

          {!skillsSearched && !skillsLoading ? (
            <EmptyState
              title="Search Agent Skills"
              description="Enter a keyword above to search community SKILL.md packages on skills.sh."
            />
          ) : skillsList.length === 0 && !skillsLoading ? (
            <EmptyState
              title="No skills found on skills.sh"
              description="Try another keyword."
            />
          ) : (
            <div className="card-grid">
              {skillsList.map((sk) => (
                <div className="card" key={sk.id}>
                  <div className="card-header">
                    <div className="card-title-group">
                      <div className="card-title">
                        <span>{sk.name}</span>
                        <span className="badge badge-success">
                          {formatCompactCount(sk.installs)} installs
                        </span>
                      </div>
                      <div className="card-sub">{sk.source}</div>
                    </div>
                  </div>

                  <div className="card-footer">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={!state.git.available}
                      onClick={() =>
                        setInstallSkillDraft({
                          title: sk.name,
                          url: sk.repoUrl,
                          branch: '',
                          subpath: '',
                          skillId: sk.skillId,
                          slug: sk.skillId.toLowerCase().replace(/[^a-z0-9-_]+/g, '-'),
                          target: 'scope',
                          pluginDir: '',
                          overwrite: false,
                          convertForAntigravity: true,
                          rewriteAgentRefs: false,
                        })
                      }
                    >
                      <DownloadIcon />
                      Install Skill
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => void handlePreviewSkill(sk)}
                    >
                      <EyeIcon />
                      Preview
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MODAL: Configure & Install MCP */}
      {installMcpDraft && (
        <Modal
          title={`Install MCP Server: ${installMcpDraft.title}`}
          onClose={() => setInstallMcpDraft(null)}
          footer={
            <>
              <button className="btn" onClick={() => setInstallMcpDraft(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                form="discover-mcp-install"
                type="submit"
                disabled={busy}
              >
                {busy ? 'Installing...' : 'Save to mcp_config.json'}
              </button>
            </>
          }
        >
          <form id="discover-mcp-install" className="form-grid" onSubmit={handleConfirmMcpInstall}>
            {installMcpDraft.options.length > 1 && (
              <div className="field">
                <label>Install Method</label>
                <select
                  className="select"
                  value={installMcpDraft.selectedOptionId}
                  onChange={(e) => switchMcpOption(e.target.value)}
                >
                  {installMcpDraft.options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="form-row">
              <div className="field">
                <label>Server Name</label>
                <input
                  className="input"
                  required
                  value={installMcpDraft.serverName}
                  onChange={(e) =>
                    setInstallMcpDraft({ ...installMcpDraft, serverName: e.target.value })
                  }
                />
              </div>
              <div className="field">
                <label>Destination</label>
                <TargetSelector
                  target={installMcpDraft.target}
                  pluginDir={installMcpDraft.pluginDir}
                  userPlugins={userPlugins}
                  scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} mcp_config.json`}
                  onChange={(t, dir) =>
                    setInstallMcpDraft({ ...installMcpDraft, target: t, pluginDir: dir })
                  }
                />
              </div>
            </div>

            {installMcpDraft.options.find((o) => o.id === installMcpDraft.selectedOptionId)
              ?.transport === 'http' ? (
              <div className="field">
                <label>Endpoint URL</label>
                <input
                  className="input"
                  required
                  value={installMcpDraft.url}
                  onChange={(e) =>
                    setInstallMcpDraft({ ...installMcpDraft, url: e.target.value })
                  }
                />
                {/\/sse(?:$|[?#])/i.test(installMcpDraft.url.trim()) && (
                  <div className="banner banner-warning" style={{ marginTop: 6 }}>
                    <span>
                      Legacy <code>/sse</code> endpoint detected. Antigravity works best via{' '}
                      <code>npx mcp-remote</code> bridge.
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const targetUrl = installMcpDraft.url.trim();
                        const headerArgs: string[] = [];
                        for (const [k, v] of Object.entries(installMcpDraft.headerValues)) {
                          if (k.trim() && v.trim()) {
                            headerArgs.push('--header', `${k.trim()}: ${v.trim()}`);
                          }
                        }
                        const args = ['-y', 'mcp-remote', targetUrl, ...headerArgs];
                        const bridgeOpt: DiscoverMcpInstallOption = {
                          id: 'mcp-remote-bridge',
                          label: 'Stdio Bridge (mcp-remote)',
                          transport: 'stdio',
                          config: { command: 'npx', args },
                          envVars: [],
                          headers: installMcpDraft.headerHints,
                        };
                        const withoutOldBridge = installMcpDraft.options.filter(
                          (o) => o.id !== 'mcp-remote-bridge'
                        );
                        setInstallMcpDraft({
                          ...installMcpDraft,
                          options: [bridgeOpt, ...withoutOldBridge],
                          selectedOptionId: bridgeOpt.id,
                          command: 'npx',
                          argsText: args.join('\n'),
                        });
                      }}
                    >
                      <ConvertIcon />
                      Use npx mcp-remote bridge
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="field">
                  <label>Command</label>
                  <input
                    className="input"
                    required
                    value={installMcpDraft.command}
                    onChange={(e) =>
                      setInstallMcpDraft({ ...installMcpDraft, command: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>Arguments (one per line)</label>
                  <textarea
                    className="textarea textarea-mono"
                    rows={3}
                    value={installMcpDraft.argsText}
                    onChange={(e) =>
                      setInstallMcpDraft({ ...installMcpDraft, argsText: e.target.value })
                    }
                  />
                </div>
              </>
            )}

            {installMcpDraft.envHints.length > 0 && (
              <div className="field">
                <label>Environment Variables</label>
                <div className="form-grid">
                  {installMcpDraft.envHints.map((ev) => (
                    <div className="field" key={ev.name}>
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span>{ev.name}</span>
                        {ev.isRequired && <span className="badge badge-warning">Required</span>}
                      </label>
                      <input
                        className="input"
                        type={ev.isSecret ? 'password' : 'text'}
                        required={Boolean(ev.isRequired)}
                        placeholder={ev.default ? `Default: ${ev.default}` : ev.description || ''}
                        value={installMcpDraft.envValues[ev.name] || ''}
                        onChange={(e) =>
                          setInstallMcpDraft({
                            ...installMcpDraft,
                            envValues: {
                              ...installMcpDraft.envValues,
                              [ev.name]: e.target.value,
                            },
                          })
                        }
                      />
                      {ev.description && <span className="field-hint">{ev.description}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {installMcpDraft.headerHints.length > 0 && (
              <div className="field">
                <label>HTTP Headers</label>
                <div className="form-grid">
                  {installMcpDraft.headerHints.map((hd) => (
                    <div className="field" key={hd.name}>
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span>{hd.name}</span>
                        {hd.isRequired && <span className="badge badge-warning">Required</span>}
                      </label>
                      <input
                        className="input"
                        type={hd.isSecret ? 'password' : 'text'}
                        required={Boolean(hd.isRequired)}
                        placeholder={hd.description || ''}
                        value={installMcpDraft.headerValues[hd.name] || ''}
                        onChange={(e) =>
                          setInstallMcpDraft({
                            ...installMcpDraft,
                            headerValues: {
                              ...installMcpDraft.headerValues,
                              [hd.name]: e.target.value,
                            },
                          })
                        }
                      />
                      {hd.description && <span className="field-hint">{hd.description}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        </Modal>
      )}

      {/* MODAL: Install Plugin from Discover */}
      {installPluginDraft && (
        <Modal
          title={`Install Plugin: ${installPluginDraft.title}`}
          onClose={() => setInstallPluginDraft(null)}
          footer={
            <>
              <button className="btn" onClick={() => setInstallPluginDraft(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                form="discover-plugin-install"
                type="submit"
                disabled={busy}
              >
                {busy ? 'Cloning...' : 'Clone & Install'}
              </button>
            </>
          }
        >
          <form
            id="discover-plugin-install"
            className="form-grid"
            onSubmit={handleConfirmPluginInstall}
          >
            <div className="field">
              <label>Git Repository URL</label>
              <input
                className="input"
                required
                value={installPluginDraft.url}
                onChange={(e) =>
                  setInstallPluginDraft({ ...installPluginDraft, url: e.target.value })
                }
              />
            </div>
            <div className="form-row">
              <div className="field">
                <label>Install Directory Slug</label>
                <input
                  className="input"
                  required
                  value={installPluginDraft.dirName}
                  onChange={(e) =>
                    setInstallPluginDraft({ ...installPluginDraft, dirName: e.target.value })
                  }
                />
              </div>
              <div className="field">
                <label>Branch (optional)</label>
                <input
                  className="input"
                  value={installPluginDraft.branch}
                  onChange={(e) =>
                    setInstallPluginDraft({ ...installPluginDraft, branch: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="field">
              <label>Subfolder Path (optional)</label>
              <input
                className="input"
                placeholder="e.g. plugins/my-plugin"
                value={installPluginDraft.subpath}
                onChange={(e) =>
                  setInstallPluginDraft({ ...installPluginDraft, subpath: e.target.value })
                }
              />
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={installPluginDraft.convertForAntigravity}
                onChange={(e) =>
                  setInstallPluginDraft({
                    ...installPluginDraft,
                    convertForAntigravity: e.target.checked,
                  })
                }
              />
              Convert for Antigravity on install (skills, commands, MCP, rules, hooks)
            </label>
            {installPluginDraft.convertForAntigravity && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={installPluginDraft.rewriteAgentRefs}
                  onChange={(e) =>
                    setInstallPluginDraft({
                      ...installPluginDraft,
                      rewriteAgentRefs: e.target.checked,
                    })
                  }
                />
                Also rewrite foreign-agent paths &amp; tool names inside markdown
              </label>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={installPluginDraft.overwrite}
                onChange={(e) =>
                  setInstallPluginDraft({ ...installPluginDraft, overwrite: e.target.checked })
                }
              />
              Overwrite if directory already exists
            </label>
          </form>
        </Modal>
      )}

      {/* MODAL: Install Skill from Discover */}
      {installSkillDraft && (
        <Modal
          title={`Install Skill: ${installSkillDraft.title}`}
          onClose={() => setInstallSkillDraft(null)}
          footer={
            <>
              <button className="btn" onClick={() => setInstallSkillDraft(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                form="discover-skill-install"
                type="submit"
                disabled={busy}
              >
                {busy ? 'Installing...' : 'Install Skill'}
              </button>
            </>
          }
        >
          <form
            id="discover-skill-install"
            className="form-grid"
            onSubmit={handleConfirmSkillInstall}
          >
            <div className="field">
              <label>Destination</label>
              <TargetSelector
                target={installSkillDraft.target}
                pluginDir={installSkillDraft.pluginDir}
                userPlugins={userPlugins}
                scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} skills/`}
                onChange={(t, dir) =>
                  setInstallSkillDraft({ ...installSkillDraft, target: t, pluginDir: dir })
                }
              />
            </div>
            <div className="form-row">
              <div className="field">
                <label>Target Skill Slug</label>
                <input
                  className="input"
                  required
                  value={installSkillDraft.slug}
                  onChange={(e) =>
                    setInstallSkillDraft({ ...installSkillDraft, slug: e.target.value })
                  }
                />
              </div>
              <div className="field">
                <label>Skill ID inside Repo</label>
                <input
                  className="input"
                  value={installSkillDraft.skillId}
                  onChange={(e) =>
                    setInstallSkillDraft({ ...installSkillDraft, skillId: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="field">
              <label>Repository URL</label>
              <input
                className="input"
                required
                value={installSkillDraft.url}
                onChange={(e) =>
                  setInstallSkillDraft({ ...installSkillDraft, url: e.target.value })
                }
              />
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={installSkillDraft.convertForAntigravity}
                onChange={(e) =>
                  setInstallSkillDraft({
                    ...installSkillDraft,
                    convertForAntigravity: e.target.checked,
                  })
                }
              />
              Convert for Antigravity on import (normalize frontmatter &amp; description)
            </label>
            {installSkillDraft.convertForAntigravity && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={installSkillDraft.rewriteAgentRefs}
                  onChange={(e) =>
                    setInstallSkillDraft({
                      ...installSkillDraft,
                      rewriteAgentRefs: e.target.checked,
                    })
                  }
                />
                Also rewrite foreign-agent paths &amp; tool names inside markdown
              </label>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={installSkillDraft.overwrite}
                onChange={(e) =>
                  setInstallSkillDraft({ ...installSkillDraft, overwrite: e.target.checked })
                }
              />
              Overwrite if skill folder exists
            </label>
          </form>
        </Modal>
      )}

      {/* DRAWER: Preview SKILL.md */}
      {previewSkill && (
        <Drawer
          title={`Preview Skill: ${previewSkill.item.name}`}
          onClose={() => setPreviewSkill(null)}
          footer={
            <>
              <button className="btn" onClick={() => setPreviewSkill(null)}>
                Close
              </button>
              <button
                className="btn btn-primary"
                disabled={!state.git.available}
                onClick={() => {
                  const sk = previewSkill.item;
                  setPreviewSkill(null);
                  setInstallSkillDraft({
                    title: sk.name,
                    url: sk.repoUrl,
                    branch: '',
                    subpath: '',
                    skillId: sk.skillId,
                    slug: sk.skillId.toLowerCase().replace(/[^a-z0-9-_]+/g, '-'),
                    target: 'scope',
                    pluginDir: '',
                    overwrite: false,
                    convertForAntigravity: true,
                    rewriteAgentRefs: false,
                  });
                }}
              >
                <DownloadIcon />
                Install Skill
              </button>
            </>
          }
        >
          <div className="form-grid">
            <div className="path-chip">Repo: {previewSkill.item.repoUrl}</div>
            {previewSkill.loading && <div className="empty-state">Fetching SKILL.md...</div>}
            {previewSkill.error && <div className="banner banner-danger">{previewSkill.error}</div>}
            {!previewSkill.loading && !previewSkill.found && !previewSkill.error && (
              <div className="banner banner-info">
                <span>
                  SKILL.md was not found at standard paths during raw preview. Clicking{' '}
                  <strong>Install Skill</strong> clones the repo and scans nested directories
                  automatically to locate <code>{previewSkill.item.skillId}</code>.
                </span>
              </div>
            )}
            {previewSkill.found && (
              <>
                {previewSkill.url && <div className="field-hint">Source: {previewSkill.url}</div>}
                <div className="code-block">{previewSkill.content}</div>
              </>
            )}
          </div>
        </Drawer>
      )}
    </div>
  );
};
