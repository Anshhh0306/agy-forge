import React, { useCallback, useEffect, useState } from 'react';
import type { ForgeStateResponse, ScopeKind } from '../server/types';
import { forgeBridge } from './api';
import {
  AnvilIcon,
  CompassIcon,
  HookIcon,
  McpIcon,
  PathIcon,
  PluginIcon,
  PlusIcon,
  RefreshIcon,
  RuleIcon,
  SearchIcon,
  SkillIcon,
  TrashIcon,
} from './components/Icons';
import { Modal } from './components/Shared';
import { DiscoverView } from './views/DiscoverView';
import { HooksView } from './views/HooksView';
import { McpView } from './views/McpView';
import { PathsView } from './views/PathsView';
import { PluginsView } from './views/PluginsView';
import { RulesView } from './views/RulesView';
import { SkillsView } from './views/SkillsView';

type TabKey = 'plugins' | 'discover' | 'mcp' | 'skills' | 'rules' | 'hooks' | 'paths';

interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

const VALID_TABS = new Set<TabKey>([
  'plugins',
  'discover',
  'mcp',
  'skills',
  'rules',
  'hooks',
  'paths',
]);

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabKey>('plugins');
  const [scope, setScope] = useState<ScopeKind>('global');
  const [activeWorkspace, setActiveWorkspace] = useState<string | undefined>(undefined);
  const [state, setState] = useState<ForgeStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [newWorkspacePath, setNewWorkspacePath] = useState('');
  const [dismissedStaleBanner, setDismissedStaleBanner] = useState(false);

  const notify = useCallback((kind: 'success' | 'error' | 'info', message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const refreshState = useCallback(
    async (nextScope = scope, nextWorkspace = activeWorkspace) => {
      setLoading(true);
      setError(null);
      try {
        const res = await forgeBridge.callTool<ForgeStateResponse>('forge_get_state', {
          scope: nextScope,
          workspacePath: nextWorkspace,
          includeBuiltin: true,
        });
        setState(res);
        setScope(res.scope);
        if (res.activeWorkspace) {
          setActiveWorkspace(res.activeWorkspace);
        } else if (res.workspaces.length > 0 && !nextWorkspace) {
          setActiveWorkspace(res.workspaces[0].path);
        }
        if (res.notice) {
          notify('info', res.notice);
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [scope, activeWorkspace, notify]
  );

  useEffect(() => {
    let mounted = true;
    const unsub = forgeBridge.onLaunch((payload) => {
      if (!mounted) return;
      if (payload.initialTab && VALID_TABS.has(payload.initialTab as TabKey)) {
        setTab(payload.initialTab as TabKey);
      }
      if (payload.initialWorkspacePath) {
        setScope('workspace');
        setActiveWorkspace(payload.initialWorkspacePath);
      }
    });

    forgeBridge.connect().then(() => {
      if (mounted) {
        void refreshState();
      }
    });

    return () => {
      mounted = false;
      unsub();
    };
    // Initial handshake runs once on mount; subsequent scope/workspace changes trigger direct refresh calls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleScopeSwitch = (nextScope: ScopeKind) => {
    if (nextScope === 'workspace' && (!state?.workspaces || state.workspaces.length === 0)) {
      setShowWorkspaceModal(true);
      return;
    }
    const ws = activeWorkspace || state?.workspaces[0]?.path;
    setScope(nextScope);
    setActiveWorkspace(ws);
    void refreshState(nextScope, ws);
  };

  const handleAddWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await forgeBridge.callTool<{ added?: string }>('forge_manage_workspaces', {
        action: 'add',
        workspacePath: newWorkspacePath,
      });
      notify('success', `Saved workspace ${res.added}`);
      setNewWorkspacePath('');
      setShowWorkspaceModal(false);
      setScope('workspace');
      setActiveWorkspace(res.added);
      await refreshState('workspace', res.added);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleRemoveWorkspace = async (workspacePath: string) => {
    try {
      await forgeBridge.callTool('forge_manage_workspaces', {
        action: 'remove',
        workspacePath,
      });
      notify('info', `Removed saved workspace ${workspacePath}`);
      const remaining = (state?.workspaces || []).filter((w) => w.path !== workspacePath);
      if (scope === 'workspace' && activeWorkspace === workspacePath) {
        if (remaining.length > 0) {
          setActiveWorkspace(remaining[0].path);
          await refreshState('workspace', remaining[0].path);
        } else {
          setScope('global');
          setActiveWorkspace(undefined);
          await refreshState('global', undefined);
        }
      } else {
        await refreshState();
      }
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const userPluginCount = state ? state.plugins.filter((p) => !p.isBuiltin).length : 0;
  const userMcpCount = state ? state.mcpServers.filter((m) => !m.isBuiltin).length : 0;
  const userSkillCount = state ? state.skills.filter((s) => !s.isBuiltin).length : 0;
  const userRuleCount = state ? state.rules.filter((r) => !r.isBuiltin).length : 0;
  const userHookCount = state
    ? state.hookBundles
        .filter((b) => !b.isBuiltin)
        .reduce((acc, b) => acc + Object.keys(b.hooks).length, 0)
    : 0;
  const pathCount = state
    ? state.pluginsJson.entries.length +
      state.pluginsJson.inherits.length +
      state.skillsJson.entries.length +
      state.skillsJson.inherits.length
    : 0;

  return (
    <div className="forge-shell">
      <header className="forge-header">
        <div className="forge-brand">
          <div className="forge-brand-icon">
            <AnvilIcon size={18} />
          </div>
          <div>
            <div className="forge-brand-title">
              <span>Forge</span>
              <span className="badge badge-info">0 AI Tokens</span>
            </div>
            <div className="forge-brand-sub">
              Direct customization manager for Antigravity
            </div>
          </div>
        </div>

        <div className="forge-header-controls">
          <div className="scope-bar">
            <button
              className={`scope-pill ${scope === 'global' ? 'active' : ''}`}
              onClick={() => handleScopeSwitch('global')}
            >
              Global
            </button>
            <button
              className={`scope-pill ${scope === 'workspace' ? 'active' : ''}`}
              onClick={() => handleScopeSwitch('workspace')}
            >
              Workspace
            </button>
          </div>

          {scope === 'workspace' && state && state.workspaces.length > 0 && (
            <select
              className="select"
              style={{ width: 'auto', maxWidth: 260 }}
              value={activeWorkspace || state.workspaces[0].path}
              onChange={(e) => {
                setActiveWorkspace(e.target.value);
                void refreshState('workspace', e.target.value);
              }}
            >
              {state.workspaces.map((w) => (
                <option key={w.path} value={w.path}>
                  {w.path}
                </option>
              ))}
            </select>
          )}

          <button
            className="btn"
            onClick={() => setShowWorkspaceModal(true)}
            title="Manage project workspace folders"
          >
            <PlusIcon />
            Workspaces
          </button>

          <button
            className="btn"
            disabled={loading}
            onClick={() => void refreshState()}
            title="Reload from disk"
          >
            <RefreshIcon />
            Refresh
          </button>
        </div>
      </header>

      <div className="forge-subbar">
        {tab !== 'discover' ? (
          <div className="search-box">
            <SearchIcon />
            <input
              placeholder={`Search ${tab}...`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        ) : (
          <div className="field-hint">
            Browse public registries for MCP servers, plugins, and skills
          </div>
        )}

        {state && (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {state.selfRuntime && (
              <div
                className="path-chip"
                title={`Forge v${state.selfRuntime.version} • Node ${state.selfRuntime.nodeVersion}${
                  state.selfRuntime.terminalLauncher
                    ? ` • Terminal: ${state.selfRuntime.terminalLauncher}`
                    : ''
                }`}
              >
                Node {state.selfRuntime.nodeVersion}
              </div>
            )}
            <div className="path-chip" title={state.scopeRoot}>
              Root: {state.scopeRoot}
            </div>
          </div>
        )}
      </div>

      <nav className="tabs-nav" aria-label="Customization sections">
        <button
          className={`tab-btn ${tab === 'plugins' ? 'active' : ''}`}
          onClick={() => setTab('plugins')}
        >
          <PluginIcon />
          Plugins
          <span className="tab-count">{userPluginCount}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'discover' ? 'active' : ''}`}
          onClick={() => setTab('discover')}
        >
          <CompassIcon />
          Discover
        </button>
        <button
          className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`}
          onClick={() => setTab('mcp')}
        >
          <McpIcon />
          MCP Servers
          <span className="tab-count">{userMcpCount}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'skills' ? 'active' : ''}`}
          onClick={() => setTab('skills')}
        >
          <SkillIcon />
          Skills
          <span className="tab-count">{userSkillCount}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'rules' ? 'active' : ''}`}
          onClick={() => setTab('rules')}
        >
          <RuleIcon />
          Rules
          <span className="tab-count">{userRuleCount}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'hooks' ? 'active' : ''}`}
          onClick={() => setTab('hooks')}
        >
          <HookIcon />
          Hooks
          <span className="tab-count">{userHookCount}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'paths' ? 'active' : ''}`}
          onClick={() => setTab('paths')}
        >
          <PathIcon />
          Linked Paths
          <span className="tab-count">{pathCount}</span>
        </button>
      </nav>

      {state?.selfRuntime?.staleOnDisk && !dismissedStaleBanner && (
        <div className="banner banner-warning">
          <span>
            <strong>Reload Forge:</strong>{' '}
            {state.selfRuntime.staleReason ||
              'A newer Forge build is installed on disk — refresh MCP Servers in Antigravity and reopen Forge.'}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setDismissedStaleBanner(true)}
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="banner banner-danger">
          <span>{error}</span>
          <button className="btn btn-sm" onClick={() => void refreshState()}>
            Retry
          </button>
        </div>
      )}

      {!state && loading && (
        <div className="empty-state">
          <strong>Loading customizations from disk...</strong>
        </div>
      )}

      {state && (
        <main>
          {tab === 'plugins' && (
            <PluginsView
              state={state}
              search={search}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'discover' && (
            <DiscoverView
              state={state}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'mcp' && (
            <McpView
              state={state}
              search={search}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'skills' && (
            <SkillsView
              state={state}
              search={search}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'rules' && (
            <RulesView
              state={state}
              search={search}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'hooks' && (
            <HooksView
              state={state}
              search={search}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
          {tab === 'paths' && (
            <PathsView
              state={state}
              onRefresh={() => refreshState()}
              notify={notify}
            />
          )}
        </main>
      )}

      {showWorkspaceModal && (
        <Modal
          title="Project Workspaces (.agents/)"
          onClose={() => setShowWorkspaceModal(false)}
        >
          <div className="form-grid">
            <form className="form-grid" onSubmit={handleAddWorkspace}>
              <div className="field">
                <label>Add Project Directory Path</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input"
                    required
                    placeholder="C:\Users\you\projects\my-app"
                    value={newWorkspacePath}
                    onChange={(e) => setNewWorkspacePath(e.target.value)}
                  />
                  <button className="btn btn-primary" type="submit">
                    Add
                  </button>
                </div>
                <span className="field-hint">
                  Forge automatically detects `.agents`, `.agent`, `_agents`, or `_agent` inside
                  the project folder.
                </span>
              </div>
            </form>

            {state && state.workspaces.length > 0 && (
              <div className="field">
                <label>Saved Workspaces</label>
                <div className="card-stack">
                  {state.workspaces.map((w) => (
                    <div
                      key={w.path}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: 'var(--bg-1)',
                        border: '1px solid var(--bd-2)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                          {w.path}
                        </div>
                        <div className="field-hint">
                          {w.exists ? `Using ${w.agentDirName}/` : 'Directory missing on disk'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setScope('workspace');
                            setActiveWorkspace(w.path);
                            setShowWorkspaceModal(false);
                            void refreshState('workspace', w.path);
                          }}
                        >
                          Switch
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleRemoveWorkspace(w.path)}
                        >
                          <TrashIcon />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              <span>{t.message}</span>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
