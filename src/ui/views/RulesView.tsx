import React, { useMemo, useState } from 'react';
import type { ForgeStateResponse, RuleEntry, RuleLocation } from '../../server/types';
import { forgeBridge } from '../api';
import { EditIcon, PlusIcon } from '../components/Icons';
import { ConfirmDeleteButton, Drawer, EmptyState } from '../components/Shared';

interface ViewProps {
  state: ForgeStateResponse;
  search: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

const RULE_BYTE_LIMIT = 24_000;

function utf8Bytes(str: string): number {
  return new TextEncoder().encode(str).length;
}

export const RulesView: React.FC<ViewProps> = ({ state, search, onRefresh, notify }) => {
  const [filter, setFilter] = useState<'user' | 'all' | 'builtin'>('user');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [readOnlyRule, setReadOnlyRule] = useState<RuleEntry | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingPath, setEditingPath] = useState<string | undefined>(undefined);
  const [location, setLocation] = useState<RuleLocation>('rules_dir');
  const [fileName, setFileName] = useState('');
  const [pluginDir, setPluginDir] = useState('');
  const [content, setContent] = useState('');

  const userPlugins = useMemo(
    () => state.plugins.filter((p) => !p.isBuiltin),
    [state.plugins]
  );

  const scopeArgs = {
    scope: state.scope,
    workspacePath: state.activeWorkspace,
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.rules.filter((r) => {
      if (filter === 'user' && r.isBuiltin) return false;
      if (filter === 'builtin' && !r.isBuiltin) return false;
      if (!q) return true;
      return (
        r.relativeLabel.toLowerCase().includes(q) ||
        r.content.toLowerCase().includes(q) ||
        (r.pluginDir || '').toLowerCase().includes(q)
      );
    });
  }, [state.rules, filter, search]);

  const openNewRule = () => {
    setReadOnlyRule(null);
    setEditingPath(undefined);
    setLocation('rules_dir');
    setFileName('coding-standards.md');
    setPluginDir(userPlugins[0]?.dir || '');
    setContent('# Project & Coding Guidelines\n\n- Keep functions concise and well-tested.\n');
    setDrawerOpen(true);
  };

  const openRule = (rule: RuleEntry) => {
    if (rule.isBuiltin) {
      setReadOnlyRule(rule);
      setDrawerOpen(true);
      return;
    }
    setReadOnlyRule(null);
    setEditingPath(rule.filePath);
    setLocation(rule.location);
    setFileName(rule.fileName);
    setPluginDir(rule.pluginDir || '');
    setContent(rule.content);
    setDrawerOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await forgeBridge.callTool('forge_save_rule', {
        ...scopeArgs,
        location,
        fileName: location === 'rules_dir' || location === 'plugin_rules' ? fileName : undefined,
        pluginDir: location === 'plugin_rules' ? pluginDir : undefined,
        filePath: editingPath,
        content,
      });
      notify('success', 'Rule saved.');
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (rule: RuleEntry) => {
    try {
      await forgeBridge.callTool('forge_delete_rule', {
        ...scopeArgs,
        filePath: rule.filePath,
      });
      notify('success', `Deleted rule "${rule.relativeLabel}".`);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const liveBytes = utf8Bytes(content);
  const livePct = Math.min(100, Math.round((liveBytes / RULE_BYTE_LIMIT) * 100));

  return (
    <div className="card-stack">
      <div className="section-toolbar">
        <div className="filter-pills">
          {(['user', 'all', 'builtin'] as const).map((f) => (
            <button
              key={f}
              className={`filter-pill ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'user' ? 'Your Rules' : f === 'all' ? 'All' : 'Built-in'}
            </button>
          ))}
        </div>

        <button className="btn btn-primary" onClick={openNewRule}>
          <PlusIcon />
          New Rule
        </button>
      </div>

      <div className="banner banner-info">
        <span>
          Antigravity enforces a <strong>24,000-byte</strong> cap per rule file (lines past the
          cap are truncated). Forge tracks exact UTF-8 bytes below so you stay within budget.
        </span>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="No rules found"
          description="Create AGENTS.md, GEMINI.md, or rules/*.md files to steer agent behavior directly."
          action={
            <button className="btn btn-primary" onClick={openNewRule}>
              <PlusIcon />
              New Rule
            </button>
          }
        />
      ) : (
        <div className="card-grid">
          {filtered.map((rule) => {
            const pct = Math.min(100, Math.round((rule.byteSize / rule.limitBytes) * 100));
            const statusCls =
              rule.byteSize > rule.limitBytes
                ? 'danger'
                : rule.byteSize > 20_000
                  ? 'warn'
                  : '';

            return (
              <div className="card" key={rule.id}>
                <div className="card-header">
                  <div className="card-title-group">
                    <div className="card-title">
                      <span>{rule.fileName}</span>
                      {rule.isBuiltin && <span className="badge">Built-in</span>}
                      {rule.pluginDir && !rule.isBuiltin && (
                        <span className="badge badge-info">{rule.pluginDir}</span>
                      )}
                    </div>
                    <div className="card-sub">{rule.relativeLabel}</div>
                  </div>
                </div>

                <div className="card-desc">
                  {rule.content.trim().slice(0, 180) || '(Empty rule file)'}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                      color: 'var(--fg-2)',
                    }}
                  >
                    <span>Per-file size</span>
                    <span>
                      {rule.byteSize.toLocaleString()} / {rule.limitBytes.toLocaleString()} B ({pct}%)
                    </span>
                  </div>
                  <div className="budget-track">
                    <div className={`budget-fill ${statusCls}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>

                <div className="card-footer">
                  <button className="btn btn-sm" onClick={() => openRule(rule)}>
                    <EditIcon />
                    {rule.isBuiltin ? 'View' : 'Edit'}
                  </button>
                  {!rule.isBuiltin && (
                    <ConfirmDeleteButton onConfirm={() => handleDelete(rule)} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {drawerOpen && (
        <Drawer
          title={
            readOnlyRule
              ? `Rule: ${readOnlyRule.relativeLabel} (Read-only)`
              : editingPath
                ? `Edit Rule: ${fileName}`
                : 'New Rule'
          }
          onClose={() => setDrawerOpen(false)}
          footer={
            readOnlyRule ? (
              <button className="btn" onClick={() => setDrawerOpen(false)}>
                Close
              </button>
            ) : (
              <>
                <button className="btn" onClick={() => setDrawerOpen(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" form="rule-form" type="submit" disabled={busy}>
                  {busy ? 'Saving...' : 'Save Rule'}
                </button>
              </>
            )
          }
        >
          {readOnlyRule ? (
            <div className="code-block">{readOnlyRule.content}</div>
          ) : (
            <form id="rule-form" className="form-grid" onSubmit={handleSave}>
              {!editingPath && (
                <>
                  <div className="field">
                    <label>Rule Location</label>
                    <select
                      className="select"
                      value={location}
                      onChange={(e) => setLocation(e.target.value as RuleLocation)}
                    >
                      <option value="rules_dir">Scope rules/*.md</option>
                      <option value="root_agents">Root AGENTS.md</option>
                      <option value="root_gemini">Root GEMINI.md</option>
                      {userPlugins.length > 0 && (
                        <option value="plugin_rules">Plugin rules/*.md</option>
                      )}
                    </select>
                  </div>

                  {location === 'plugin_rules' && (
                    <div className="field">
                      <label>Target Plugin</label>
                      <select
                        className="select"
                        value={pluginDir}
                        onChange={(e) => setPluginDir(e.target.value)}
                      >
                        {userPlugins.map((p) => (
                          <option key={p.dir} value={p.dir}>
                            {p.displayName || p.name} ({p.dir})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {(location === 'rules_dir' || location === 'plugin_rules') && (
                    <div className="field">
                      <label>Markdown Filename</label>
                      <input
                        className="input"
                        required
                        placeholder={location === 'plugin_rules' ? 'AGENTS.md' : 'style-rules.md'}
                        value={fileName}
                        onChange={(e) => setFileName(e.target.value)}
                      />
                    </div>
                  )}
                </>
              )}

              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>Rule Markdown Content</label>
                  <span className="field-hint">
                    {liveBytes.toLocaleString()} / {RULE_BYTE_LIMIT.toLocaleString()} bytes ({livePct}%)
                  </span>
                </div>
                <div className="budget-track">
                  <div
                    className={`budget-fill ${
                      liveBytes > RULE_BYTE_LIMIT ? 'danger' : liveBytes > 20_000 ? 'warn' : ''
                    }`}
                    style={{ width: `${livePct}%` }}
                  />
                </div>
                <textarea
                  className="textarea textarea-mono"
                  rows={16}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                />
              </div>
            </form>
          )}
        </Drawer>
      )}
    </div>
  );
};
