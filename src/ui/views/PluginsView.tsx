import React, { useMemo, useState } from 'react';
import type {
  ConvertOptions,
  ConvertReport,
  ForgeStateResponse,
  PluginRuntimeHealth,
  PluginSummary,
  PrebuiltMcpOption,
} from '../../server/types';
import { forgeBridge } from '../api';
import {
  ConvertIcon,
  EditIcon,
  FolderIcon,
  GitIcon,
  PlusIcon,
  RefreshIcon,
} from '../components/Icons';
import {
  ConfirmDeleteButton,
  Drawer,
  EmptyState,
  healthStatusLabel,
  Modal,
  OpenTerminalButton,
  RuntimeHealthBanner,
} from '../components/Shared';

const DEFAULT_CONVERT_OPTIONS: ConvertOptions = {
  convertManifest: true,
  convertSkills: true,
  convertCommands: true,
  convertMcp: true,
  convertRules: true,
  convertHooks: true,
  rewriteAgentRefs: false,
  overwriteStaged: false,
  preferPrebuiltMcp: false,
};

interface ViewProps {
  state: ForgeStateResponse;
  search: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

export const PluginsView: React.FC<ViewProps> = ({ state, search, onRefresh, notify }) => {
  const [filter, setFilter] = useState<'all' | 'user' | 'builtin'>('all');
  const [showGitModal, setShowGitModal] = useState(false);
  const [showLocalModal, setShowLocalModal] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedPlugin, setSelectedPlugin] = useState<PluginSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionHealthNotice, setActionHealthNotice] = useState<{
    title: string;
    reasons: string[];
    suggestedCommand?: string;
    workingDir?: string;
    prebuiltOption?: PrebuiltMcpOption;
    pluginDir?: string;
  } | null>(null);

  // Git install form
  const [gitUrl, setGitUrl] = useState('');
  const [gitBranch, setGitBranch] = useState('');
  const [gitSubpath, setGitSubpath] = useState('');
  const [gitDirName, setGitDirName] = useState('');
  const [gitOverwrite, setGitOverwrite] = useState(false);
  const [gitConvert, setGitConvert] = useState(true);
  const [gitRewriteRefs, setGitRewriteRefs] = useState(false);

  // Local install form
  const [localPath, setLocalPath] = useState('');
  const [localMode, setLocalMode] = useState<'copy' | 'link'>('copy');
  const [localDirName, setLocalDirName] = useState('');
  const [localOverwrite, setLocalOverwrite] = useState(false);
  const [localConvert, setLocalConvert] = useState(true);
  const [localRewriteRefs, setLocalRewriteRefs] = useState(false);

  // Convert plugin modal
  const [convertTarget, setConvertTarget] = useState<PluginSummary | null>(null);
  const [convertOpts, setConvertOpts] = useState<ConvertOptions>({ ...DEFAULT_CONVERT_OPTIONS });
  const [convertPreview, setConvertPreview] = useState<ConvertReport | null>(null);
  const [convertLoading, setConvertLoading] = useState(false);

  // Create plugin form
  const [createDir, setCreateDir] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createDesc, setCreateDesc] = useState('');
  const [createVersion, setCreateVersion] = useState('1.0.0');
  const [createAuthor, setCreateAuthor] = useState('');
  const [createRepo, setCreateRepo] = useState('');
  const [createPrompts, setCreatePrompts] = useState('');

  // Edit manifest drawer form
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editHomepage, setEditHomepage] = useState('');
  const [editRepo, setEditRepo] = useState('');
  const [editPrompts, setEditPrompts] = useState('');
  const [editDisabled, setEditDisabled] = useState(false);

  const openInspector = (plugin: PluginSummary) => {
    setSelectedPlugin(plugin);
    setEditDisplayName(plugin.displayName || '');
    setEditDesc(plugin.description || '');
    setEditVersion(plugin.version || '');
    setEditHomepage(plugin.homepage || '');
    setEditRepo(
      typeof plugin.repository === 'string'
        ? plugin.repository
        : plugin.repository?.url || ''
    );
    setEditPrompts((plugin.suggestedPrompts || []).join('\n'));
    setEditDisabled(plugin.disabledInManifest);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.plugins.filter((p) => {
      if (filter === 'user' && p.isBuiltin) return false;
      if (filter === 'builtin' && !p.isBuiltin) return false;
      if (!q) return true;
      return (
        p.dir.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.displayName || '').toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q)
      );
    });
  }, [state.plugins, filter, search]);

  const scopeArgs = {
    scope: state.scope,
    workspacePath: state.activeWorkspace,
  };

  const runConvertPreview = async (plugin: PluginSummary, opts: ConvertOptions) => {
    setConvertLoading(true);
    try {
      const report = await forgeBridge.callTool<ConvertReport>('forge_convert_plugin', {
        ...scopeArgs,
        dir: plugin.dir,
        options: { ...opts, dryRun: true },
      });
      setConvertPreview(report);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setConvertLoading(false);
    }
  };

  const openConvertModal = (plugin: PluginSummary) => {
    const initial = { ...DEFAULT_CONVERT_OPTIONS };
    setConvertTarget(plugin);
    setConvertOpts(initial);
    setConvertPreview(null);
    void runConvertPreview(plugin, initial);
  };

  const updateConvertOption = (key: keyof ConvertOptions, value: boolean) => {
    const next = { ...convertOpts, [key]: value };
    setConvertOpts(next);
    if (convertTarget) {
      void runConvertPreview(convertTarget, next);
    }
  };

  const handleApplyConvert = async () => {
    if (!convertTarget) return;
    setBusy(true);
    try {
      const report = await forgeBridge.callTool<ConvertReport>('forge_convert_plugin', {
        ...scopeArgs,
        dir: convertTarget.dir,
        options: { ...convertOpts, dryRun: false },
      });
      notify('success', `${convertTarget.dir}: ${report.summary}`);
      setConvertTarget(null);
      setConvertPreview(null);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleInstallGit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        dir: string;
        path?: string;
        convertReport?: ConvertReport;
        health?: PluginRuntimeHealth;
      }>('forge_install_plugin_git', {
        ...scopeArgs,
        url: gitUrl,
        branch: gitBranch || undefined,
        subpath: gitSubpath || undefined,
        dirName: gitDirName || undefined,
        overwrite: gitOverwrite,
        convertForAntigravity: gitConvert,
        convertOptions: gitConvert ? { rewriteAgentRefs: gitRewriteRefs } : undefined,
      });

      if (res.health && res.health.status !== 'healthy') {
        const label = healthStatusLabel(res.health.status);
        setActionHealthNotice({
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
        setActionHealthNotice(null);
        notify(
          'success',
          res.convertReport
            ? `Installed plugin "${res.dir}" (${res.convertReport.summary})`
            : `Installed plugin "${res.dir}" directly from Git.`
        );
      }
      setShowGitModal(false);
      setGitUrl('');
      setGitBranch('');
      setGitSubpath('');
      setGitDirName('');
      setGitOverwrite(false);
      setGitConvert(true);
      setGitRewriteRefs(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleInstallLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        dir: string;
        path?: string;
        mode: string;
        convertReport?: ConvertReport;
        health?: PluginRuntimeHealth;
      }>('forge_install_plugin_local', {
        ...scopeArgs,
        sourcePath: localPath,
        mode: localMode,
        dirName: localDirName || undefined,
        overwrite: localOverwrite,
        convertForAntigravity: localMode === 'copy' ? localConvert : false,
        convertOptions:
          localMode === 'copy' && localConvert ? { rewriteAgentRefs: localRewriteRefs } : undefined,
      });
      const baseMsg =
        res.mode === 'link'
          ? `Linked local plugin "${res.dir}" in plugins.json.`
          : `Copied local plugin into "${res.dir}".`;

      if (res.health && res.health.status !== 'healthy') {
        const label = healthStatusLabel(res.health.status);
        setActionHealthNotice({
          title: `${res.dir} — ${label}`,
          reasons: res.health.issues.map((i) => i.reason),
          suggestedCommand: res.health.suggestedCommand,
          workingDir: res.health.workingDir,
          prebuiltOption: res.health.prebuiltOption,
          pluginDir: res.dir,
        });
        notify(
          'info',
          res.health.status === 'platform_warning'
            ? `${baseMsg} See banner for Windows compatibility warnings.`
            : `${baseMsg} Local setup is required before its MCP server can start.`
        );
      } else {
        setActionHealthNotice(null);
        notify('success', res.convertReport ? `${baseMsg} (${res.convertReport.summary})` : baseMsg);
      }
      setShowLocalModal(false);
      setLocalPath('');
      setLocalDirName('');
      setLocalOverwrite(false);
      setLocalConvert(true);
      setLocalRewriteRefs(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const prompts = createPrompts
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
      const res = await forgeBridge.callTool<{ dir: string }>('forge_create_plugin', {
        ...scopeArgs,
        dirName: createDir,
        name: createDir,
        displayName: createDisplayName || undefined,
        description: createDesc || undefined,
        version: createVersion || undefined,
        author: createAuthor || undefined,
        repository: createRepo || undefined,
        suggestedPrompts: prompts.length > 0 ? prompts : undefined,
      });
      notify('success', `Created plugin "${res.dir}".`);
      setShowCreateModal(false);
      setCreateDir('');
      setCreateDisplayName('');
      setCreateDesc('');
      setCreateAuthor('');
      setCreateRepo('');
      setCreatePrompts('');
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlugin) return;
    setBusy(true);
    try {
      const prompts = editPrompts
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
      await forgeBridge.callTool('forge_edit_plugin', {
        ...scopeArgs,
        dir: selectedPlugin.dir,
        manifest: {
          displayName: editDisplayName,
          description: editDesc,
          version: editVersion,
          homepage: editHomepage,
          repository: editRepo,
          suggestedPrompts: prompts,
          disabled: editDisabled,
        },
      });
      notify('success', `Updated plugin.json for "${selectedPlugin.dir}".`);
      setSelectedPlugin(null);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleGitPull = async (dir: string) => {
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        dir: string;
        path?: string;
        output: string;
        updated?: boolean;
        reconverted?: boolean;
        convertActionsCount?: number;
        health?: PluginRuntimeHealth;
        rebuildRecommended?: boolean;
        rebuildCommand?: string;
        rebuildReason?: string;
      }>('forge_update_plugin', {
        ...scopeArgs,
        dir,
      });

      const reconvertText =
        res.reconverted && (res.convertActionsCount ?? 0) > 0
          ? `Updated "${res.dir}" from Git and re-converted ${res.convertActionsCount} file(s) for Antigravity.`
          : `${res.dir}: ${res.output}`;

      const needsAttention =
        Boolean(res.health && res.health.status !== 'healthy') || Boolean(res.rebuildRecommended);

      if (needsAttention) {
        const reasons = [
          ...(res.health?.issues.map((i) => i.reason) || []),
          ...(res.rebuildReason ? [res.rebuildReason] : []),
        ];
        const uniqueReasons = [...new Set(reasons)];
        const statusTitle =
          res.health && res.health.status !== 'healthy'
            ? healthStatusLabel(res.health.status)
            : 'Rebuild Recommended';
        setActionHealthNotice({
          title: `${reconvertText} (${statusTitle})`,
          reasons: uniqueReasons.length > 0 ? uniqueReasons : ['Local build is recommended after pulling new commits.'],
          suggestedCommand: res.health?.suggestedCommand || res.rebuildCommand,
          workingDir: res.health?.workingDir || (res.rebuildRecommended ? res.path : undefined),
          prebuiltOption: res.health?.prebuiltOption,
          pluginDir: res.dir,
        });
        notify('info', `${reconvertText} See banner for build instructions.`);
      } else {
        setActionHealthNotice(null);
        notify('success', reconvertText);
      }
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (dir: string) => {
    try {
      await forgeBridge.callTool('forge_delete_plugin', {
        ...scopeArgs,
        dir,
      });
      notify('success', `Uninstalled plugin "${dir}".`);
      if (selectedPlugin?.dir === dir) {
        setSelectedPlugin(null);
      }
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  return (
    <div className="card-stack">
      <div className="section-toolbar">
        <div className="filter-pills">
          {(['all', 'user', 'builtin'] as const).map((f) => (
            <button
              key={f}
              className={`filter-pill ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'All Plugins' : f === 'user' ? 'Installed / Custom' : 'Built-in'}
            </button>
          ))}
        </div>

        <div className="toolbar-actions">
          <button
            className="btn btn-primary"
            disabled={!state.git.available}
            title={
              state.git.available
                ? 'Clone a Git repo URL directly into plugins/'
                : 'Git executable not detected in PATH'
            }
            onClick={() => setShowGitModal(true)}
          >
            <GitIcon />
            Install from Git URL
          </button>
          <button className="btn" onClick={() => setShowLocalModal(true)}>
            <FolderIcon />
            Install Local Folder
          </button>
          <button className="btn" onClick={() => setShowCreateModal(true)}>
            <PlusIcon />
            New Plugin
          </button>
        </div>
      </div>

      <div className="banner banner-info">
        <span>
          <strong>Safe Toggle Policy:</strong> Forge installs, adapts, updates, and edits plugin
          bundles directly on disk with 0 tokens. To turn an installed plugin on or off globally,
          use Antigravity&apos;s native <strong>Customizations</strong> toggle so{' '}
          <code>config.json</code> is never clobbered.
        </span>
      </div>

      {actionHealthNotice && (
        <RuntimeHealthBanner
          title={actionHealthNotice.title}
          reasons={actionHealthNotice.reasons}
          suggestedCommand={actionHealthNotice.suggestedCommand}
          workingDir={actionHealthNotice.workingDir}
          prebuiltOption={actionHealthNotice.prebuiltOption}
          pluginDir={actionHealthNotice.pluginDir}
          scopeArgs={scopeArgs}
          onPrebuiltApplied={async () => {
            setActionHealthNotice(null);
            await onRefresh();
          }}
          onNotify={notify}
          onDismiss={() => setActionHealthNotice(null)}
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title="No plugins match this filter"
          description="Paste any GitHub repository URL or local folder path to install a plugin directly."
          action={
            <button className="btn btn-primary" onClick={() => setShowGitModal(true)}>
              <GitIcon />
              Install from Git URL
            </button>
          }
        />
      ) : (
        <div className="card-grid">
          {filtered.map((plugin) => (
            <div className="card" key={`${plugin.isBuiltin ? 'b' : 'u'}-${plugin.dir}`}>
              <div className="card-header">
                <div className="card-title-group">
                  <div className="card-title">
                    <span>{plugin.displayName || plugin.name}</span>
                    {plugin.version && <span className="badge">v{plugin.version}</span>}
                    {plugin.isSelf && <span className="badge badge-info">Forge</span>}
                    {plugin.isBuiltin ? (
                      <span className="badge">Built-in</span>
                    ) : (
                      <span className={`badge ${plugin.enabled ? 'badge-success' : 'badge-warning'}`}>
                        {plugin.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    )}
                    {!plugin.isBuiltin && plugin.health?.status === 'needs_build' && (
                      <span className="badge badge-warning">Needs Build</span>
                    )}
                    {!plugin.isBuiltin && plugin.health?.status === 'missing_runtime' && (
                      <span className="badge badge-danger">Missing Runtime</span>
                    )}
                    {!plugin.isBuiltin && plugin.health?.status === 'platform_warning' && (
                      <span className="badge badge-warning">Windows Warning</span>
                    )}
                  </div>
                  <div className="card-sub">dir: {plugin.dir}</div>
                </div>
              </div>

              <div className="card-desc">
                {plugin.description || 'No description provided in plugin.json.'}
              </div>

              {!plugin.isBuiltin && plugin.health && plugin.health.status !== 'healthy' && (
                <RuntimeHealthBanner
                  compact
                  reasons={plugin.health.issues.map((iss) => iss.reason)}
                  suggestedCommand={plugin.health.suggestedCommand}
                  workingDir={plugin.health.workingDir}
                  prebuiltOption={plugin.health.prebuiltOption}
                  pluginDir={plugin.dir}
                  scopeArgs={scopeArgs}
                  onPrebuiltApplied={onRefresh}
                  onNotify={notify}
                />
              )}

              <div className="card-meta">
                {plugin.skills.length > 0 && (
                  <span className="badge">{plugin.skills.length} skill(s)</span>
                )}
                {plugin.mcpServers.length > 0 && (
                  <span className="badge badge-info">{plugin.mcpServers.length} MCP</span>
                )}
                {plugin.rules.length > 0 && (
                  <span className="badge">{plugin.rules.length} rule(s)</span>
                )}
                {plugin.hasHooks && <span className="badge badge-warning">hooks.json</span>}
                {(plugin.hasGit || plugin.forgeSource) && (
                  <span className="badge badge-success">Git-backed</span>
                )}
              </div>

              <div className="card-footer">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-sm"
                    onClick={() => openInspector(plugin)}
                  >
                    <EditIcon />
                    {plugin.isBuiltin ? 'Inspect' : 'Inspect / Edit'}
                  </button>
                  {!plugin.isBuiltin && (
                    <button
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => openConvertModal(plugin)}
                      title="Convert or normalize skills, commands, rules, hooks, and MCP configs for Antigravity (0 tokens)"
                    >
                      <ConvertIcon />
                      Convert
                    </button>
                  )}
                  {!plugin.isBuiltin && (plugin.hasGit || plugin.forgeSource) && (
                    <button
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => handleGitPull(plugin.dir)}
                      title="Pull latest changes from Git"
                    >
                      <RefreshIcon />
                      Update
                    </button>
                  )}
                </div>

                {!plugin.isBuiltin && !plugin.isSelf && (
                  <ConfirmDeleteButton
                    label="Uninstall"
                    confirmLabel="Uninstall"
                    onConfirm={() => handleDelete(plugin.dir)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showGitModal && (
        <Modal
          title="Install Plugin from Git Repository"
          onClose={() => setShowGitModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowGitModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="git-install-form" type="submit" disabled={busy}>
                {busy ? 'Cloning...' : 'Clone & Install'}
              </button>
            </>
          }
        >
          <form id="git-install-form" className="form-grid" onSubmit={handleInstallGit}>
            <div className="field">
              <label>Repository URL (GitHub / GitLab / SSH)</label>
              <input
                className="input"
                required
                placeholder="https://github.com/org/my-plugin or .../tree/main/subdir"
                value={gitUrl}
                onChange={(e) => setGitUrl(e.target.value)}
              />
              <span className="field-hint">
                Supports native Antigravity plugins, Claude Code (.claude-plugin), Gemini CLI
                extensions, standalone SKILL.md repos, or plain folders.
              </span>
            </div>

            <div className="form-row">
              <div className="field">
                <label>Branch / Tag (optional)</label>
                <input
                  className="input"
                  placeholder="Auto-detected or default branch"
                  value={gitBranch}
                  onChange={(e) => setGitBranch(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Subfolder Path (optional)</label>
                <input
                  className="input"
                  placeholder="e.g. plugins/my-tool"
                  value={gitSubpath}
                  onChange={(e) => setGitSubpath(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Install Directory Slug (optional)</label>
              <input
                className="input"
                placeholder="Auto-derived from repo or subfolder name"
                value={gitDirName}
                onChange={(e) => setGitDirName(e.target.value)}
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={gitConvert}
                onChange={(e) => setGitConvert(e.target.checked)}
              />
              Convert for Antigravity on install (manifest, skills, commands, MCP, rules, hooks)
            </label>

            {gitConvert && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={gitRewriteRefs}
                  onChange={(e) => setGitRewriteRefs(e.target.checked)}
                />
                Also rewrite foreign-agent paths &amp; tool names (e.g. ~/.claude, Bash) inside markdown
              </label>
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={gitOverwrite}
                onChange={(e) => setGitOverwrite(e.target.checked)}
              />
              Overwrite if directory already exists
            </label>
          </form>
        </Modal>
      )}

      {showLocalModal && (
        <Modal
          title="Install or Link Local Plugin Folder"
          onClose={() => setShowLocalModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowLocalModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="local-install-form" type="submit" disabled={busy}>
                {busy ? 'Working...' : localMode === 'link' ? 'Link in plugins.json' : 'Copy into plugins/'}
              </button>
            </>
          }
        >
          <form id="local-install-form" className="form-grid" onSubmit={handleInstallLocal}>
            <div className="field">
              <label>Local Folder Path</label>
              <input
                className="input"
                required
                placeholder="C:\Users\you\projects\my-plugin or ~/plugins/my-plugin"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
              />
            </div>

            <div className="field">
              <label>Install Mode</label>
              <select
                className="select"
                value={localMode}
                onChange={(e) => setLocalMode(e.target.value === 'link' ? 'link' : 'copy')}
              >
                <option value="copy">Copy folder into scope plugins/ directory</option>
                <option value="link">Link externally via plugins.json (live edits, no copy)</option>
              </select>
            </div>

            {localMode === 'copy' && (
              <>
                <div className="field">
                  <label>Target Directory Slug (optional)</label>
                  <input
                    className="input"
                    placeholder="Defaults to source folder name"
                    value={localDirName}
                    onChange={(e) => setLocalDirName(e.target.value)}
                  />
                </div>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={localConvert}
                    onChange={(e) => setLocalConvert(e.target.checked)}
                  />
                  Convert for Antigravity on copy (manifest, skills, commands, MCP, rules, hooks)
                </label>

                {localConvert && (
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={localRewriteRefs}
                      onChange={(e) => setLocalRewriteRefs(e.target.checked)}
                    />
                    Also rewrite foreign-agent paths &amp; tool names inside markdown
                  </label>
                )}

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={localOverwrite}
                    onChange={(e) => setLocalOverwrite(e.target.checked)}
                  />
                  Overwrite if directory already exists
                </label>
              </>
            )}
          </form>
        </Modal>
      )}

      {showCreateModal && (
        <Modal
          title="Create New Plugin"
          onClose={() => setShowCreateModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowCreateModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="create-plugin-form" type="submit" disabled={busy}>
                {busy ? 'Creating...' : 'Create Plugin'}
              </button>
            </>
          }
        >
          <form id="create-plugin-form" className="form-grid" onSubmit={handleCreate}>
            <div className="form-row">
              <div className="field">
                <label>Directory Slug (required)</label>
                <input
                  className="input"
                  required
                  placeholder="my-awesome-plugin"
                  value={createDir}
                  onChange={(e) => setCreateDir(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Display Name</label>
                <input
                  className="input"
                  placeholder="My Awesome Plugin"
                  value={createDisplayName}
                  onChange={(e) => setCreateDisplayName(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Description</label>
              <textarea
                className="textarea"
                rows={2}
                placeholder="One or two sentences explaining what this plugin provides."
                value={createDesc}
                onChange={(e) => setCreateDesc(e.target.value)}
              />
            </div>

            <div className="form-row">
              <div className="field">
                <label>Version</label>
                <input
                  className="input"
                  value={createVersion}
                  onChange={(e) => setCreateVersion(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Author (optional)</label>
                <input
                  className="input"
                  placeholder="Your name or team"
                  value={createAuthor}
                  onChange={(e) => setCreateAuthor(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Repository URL (optional)</label>
              <input
                className="input"
                placeholder="https://github.com/..."
                value={createRepo}
                onChange={(e) => setCreateRepo(e.target.value)}
              />
            </div>

            <div className="field">
              <label>Suggested Prompts (up to 3, one per line)</label>
              <textarea
                className="textarea"
                rows={3}
                placeholder="Summarize today's commits&#10;Check schema drift"
                value={createPrompts}
                onChange={(e) => setCreatePrompts(e.target.value)}
              />
            </div>
          </form>
        </Modal>
      )}

      {selectedPlugin && (
        <Drawer
          title={`Plugin: ${selectedPlugin.displayName || selectedPlugin.name}`}
          onClose={() => setSelectedPlugin(null)}
          footer={
            selectedPlugin.isBuiltin ? (
              <button className="btn" onClick={() => setSelectedPlugin(null)}>
                Close
              </button>
            ) : (
              <>
                <OpenTerminalButton dirPath={selectedPlugin.path} onNotify={notify} />
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    const target = selectedPlugin;
                    setSelectedPlugin(null);
                    openConvertModal(target);
                  }}
                >
                  <ConvertIcon />
                  Convert for Antigravity
                </button>
                <button className="btn" onClick={() => setSelectedPlugin(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" form="edit-plugin-form" type="submit" disabled={busy}>
                  {busy ? 'Saving...' : 'Save plugin.json'}
                </button>
              </>
            )
          }
        >
          <div className="form-grid">
            {!selectedPlugin.isBuiltin &&
              selectedPlugin.health &&
              selectedPlugin.health.status !== 'healthy' && (
                <RuntimeHealthBanner
                  title={healthStatusLabel(selectedPlugin.health.status)}
                  reasons={selectedPlugin.health.issues.map((i) => i.reason)}
                  suggestedCommand={selectedPlugin.health.suggestedCommand}
                  workingDir={selectedPlugin.health.workingDir}
                  prebuiltOption={selectedPlugin.health.prebuiltOption}
                  pluginDir={selectedPlugin.dir}
                  scopeArgs={scopeArgs}
                  onPrebuiltApplied={async () => {
                    setSelectedPlugin(null);
                    await onRefresh();
                  }}
                  onNotify={notify}
                />
              )}
            <div className="code-block">
              Path: {selectedPlugin.path}
              {'\n'}Skills (slash triggers):{' '}
              {selectedPlugin.skills.length > 0
                ? selectedPlugin.skills.map((s) => `/${s}`).join(', ')
                : 'None'}
              {'\n'}MCP Servers (loaded in MCP Servers panel, not in /):{' '}
              {selectedPlugin.mcpServers.join(', ') || 'None'}
              {'\n'}Rules: {selectedPlugin.rules.join(', ') || 'None'}
              {'\n'}Agents: {selectedPlugin.agents.join(', ') || 'None'}
              {'\n'}Hooks: {selectedPlugin.hasHooks ? 'hooks.json present' : 'None'}
              {selectedPlugin.forgeSource
                ? `\nSource: ${selectedPlugin.forgeSource.url}${
                    selectedPlugin.forgeSource.subpath ? ` (${selectedPlugin.forgeSource.subpath})` : ''
                  }`
                : ''}
            </div>

            {!selectedPlugin.isBuiltin && (
              <form id="edit-plugin-form" className="form-grid" onSubmit={handleSaveManifest}>
                <div className="form-row">
                  <div className="field">
                    <label>Display Name</label>
                    <input
                      className="input"
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Version</label>
                    <input
                      className="input"
                      value={editVersion}
                      onChange={(e) => setEditVersion(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label>Description</label>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                  />
                </div>

                <div className="form-row">
                  <div className="field">
                    <label>Homepage (https://)</label>
                    <input
                      className="input"
                      value={editHomepage}
                      onChange={(e) => setEditHomepage(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Repository (https://)</label>
                    <input
                      className="input"
                      value={editRepo}
                      onChange={(e) => setEditRepo(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label>Suggested Prompts (max 3, one per line)</label>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={editPrompts}
                    onChange={(e) => setEditPrompts(e.target.value)}
                  />
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={editDisabled}
                    onChange={(e) => setEditDisabled(e.target.checked)}
                  />
                  Manifest default disabled (`&quot;disabled&quot;: true` in plugin.json)
                </label>
              </form>
            )}
          </div>
        </Drawer>
      )}

      {convertTarget && (
        <Modal
          title={`Convert for Antigravity: ${convertTarget.displayName || convertTarget.name}`}
          onClose={() => {
            setConvertTarget(null);
            setConvertPreview(null);
          }}
          footer={
            <>
              <button
                className="btn"
                onClick={() => {
                  setConvertTarget(null);
                  setConvertPreview(null);
                }}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || convertLoading}
                onClick={() => void handleApplyConvert()}
              >
                <ConvertIcon />
                {busy ? 'Converting...' : 'Convert Now'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <div className="banner banner-info">
              <span>
                Converts Claude Code, Cursor, Codex, Gemini CLI, Windsurf, or Cline structures
                directly on disk with <strong>0 AI tokens</strong>. Preview updates live below.
              </span>
            </div>

            {convertPreview && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <span className="field-hint" style={{ marginRight: 4 }}>
                  Detected formats:
                </span>
                {convertPreview.detectedFormats.length > 0 ? (
                  convertPreview.detectedFormats.map((fmt) => (
                    <span className="badge badge-info" key={fmt}>
                      {fmt}
                    </span>
                  ))
                ) : (
                  <span className="badge">Standard layout</span>
                )}
              </div>
            )}

            <div className="form-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertManifest !== false}
                  onChange={(e) => updateConvertOption('convertManifest', e.target.checked)}
                />
                Normalize manifest (plugin.json)
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertSkills !== false}
                  onChange={(e) => updateConvertOption('convertSkills', e.target.checked)}
                />
                Stage &amp; normalize skills (SKILL.md)
              </label>
            </div>

            <div className="form-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertCommands !== false}
                  onChange={(e) => updateConvertOption('convertCommands', e.target.checked)}
                />
                Convert commands/*.md → skills/
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertMcp !== false}
                  onChange={(e) => updateConvertOption('convertMcp', e.target.checked)}
                />
                Convert MCP configs → mcp_config.json
              </label>
            </div>

            <div className="form-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertRules !== false}
                  onChange={(e) => updateConvertOption('convertRules', e.target.checked)}
                />
                Convert CLAUDE.md / .mdc / instructions → rules/
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={convertOpts.convertHooks !== false}
                  onChange={(e) => updateConvertOption('convertHooks', e.target.checked)}
                />
                Convert hooks.json &amp; event names
              </label>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(convertOpts.rewriteAgentRefs)}
                onChange={(e) => updateConvertOption('rewriteAgentRefs', e.target.checked)}
              />
              Rewrite foreign-agent paths &amp; tool names (e.g. ~/.claude → ~/.gemini/config, Bash → run_command)
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(convertOpts.preferPrebuiltMcp)}
                onChange={(e) => updateConvertOption('preferPrebuiltMcp', e.target.checked)}
              />
              Use official prebuilt package from <code>server.json</code> (when available)
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(convertOpts.overwriteStaged)}
                onChange={(e) => updateConvertOption('overwriteStaged', e.target.checked)}
              />
              Overwrite already-converted Antigravity target files if present
            </label>

            {convertPreview?.warnings && convertPreview.warnings.length > 0 && (
              <RuntimeHealthBanner
                compact
                title="Windows Compatibility Warning"
                reasons={convertPreview.warnings}
              />
            )}

            <div className="field">
              <label>
                Conversion Preview {convertLoading ? '(Updating...)' : ''}
              </label>
              {convertPreview ? (
                convertPreview.actions.length === 0 ? (
                  <div className="code-block">
                    No conversion changes needed — this plugin already matches Antigravity layout.
                  </div>
                ) : (
                  <div
                    className="code-block"
                    style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 6 }}
                  >
                    {convertPreview.actions.map((act, idx) => (
                      <div
                        key={`${act.category}-${act.target}-${idx}`}
                        style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}
                      >
                        <span
                          className={`badge ${
                            act.action === 'create'
                              ? 'badge-success'
                              : act.action === 'update'
                                ? 'badge-info'
                                : 'badge-warning'
                          }`}
                        >
                          {act.action}
                        </span>
                        <span className="badge">{act.category}</span>
                        <code>{act.target}</code>
                        <span style={{ opacity: 0.85 }}>— {act.detail}</span>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="code-block">Scanning plugin directory...</div>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
