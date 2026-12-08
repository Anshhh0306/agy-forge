import React, { useEffect, useMemo, useState } from 'react';
import type {
  ForgeStateResponse,
  HookHandler,
  HookMatcherGroup,
  HookSpec,
  HookTargetBundle,
} from '../../server/types';
import { forgeBridge } from '../api';
import { EditIcon, PlusIcon } from '../components/Icons';
import { ConfirmDeleteButton, Drawer, EmptyState } from '../components/Shared';

interface ViewProps {
  state: ForgeStateResponse;
  search: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

const GROUPED_EVENTS = ['PreToolUse', 'PostToolUse'] as const;
const FLAT_EVENTS = ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop'] as const;

export const HooksView: React.FC<ViewProps> = ({ state, search, onRefresh, notify }) => {
  const [selectedBundleKey, setSelectedBundleKey] = useState<string>('scope::');
  const [mode, setMode] = useState<'visual' | 'raw'>('visual');
  const [rawJson, setRawJson] = useState('{\n}\n');
  const [busy, setBusy] = useState(false);

  // Hook editor drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [originalHookName, setOriginalHookName] = useState<string | undefined>(undefined);
  const [hookName, setHookName] = useState('');
  const [hookEnabled, setHookEnabled] = useState(true);
  const [groupedDraft, setGroupedDraft] = useState<
    Record<(typeof GROUPED_EVENTS)[number], HookMatcherGroup[]>
  >({
    PreToolUse: [],
    PostToolUse: [],
  });
  const [flatDraft, setFlatDraft] = useState<Record<(typeof FLAT_EVENTS)[number], HookHandler[]>>({
    SessionStart: [],
    PreInvocation: [],
    PostInvocation: [],
    Stop: [],
  });

  const bundleKey = (b: HookTargetBundle) => `${b.target}::${b.pluginDir || ''}`;

  const activeBundle = useMemo(() => {
    return (
      state.hookBundles.find((b) => bundleKey(b) === selectedBundleKey) ||
      state.hookBundles[0]
    );
  }, [state.hookBundles, selectedBundleKey]);

  useEffect(() => {
    if (activeBundle) {
      setRawJson(activeBundle.rawJson || '{\n}\n');
    }
  }, [activeBundle]);

  const scopeArgs = {
    scope: state.scope,
    workspacePath: state.activeWorkspace,
  };

  const hookEntries = useMemo(() => {
    if (!activeBundle) return [];
    const q = search.trim().toLowerCase();
    return Object.entries(activeBundle.hooks).filter(([name, spec]) => {
      if (!q) return true;
      return (
        name.toLowerCase().includes(q) ||
        JSON.stringify(spec).toLowerCase().includes(q)
      );
    });
  }, [activeBundle, search]);

  const openNewHook = () => {
    setOriginalHookName(undefined);
    setHookName('pre-command-guard');
    setHookEnabled(true);
    setGroupedDraft({
      PreToolUse: [
        {
          matcher: 'run_command',
          hooks: [{ type: 'command', command: './scripts/check.sh', timeout: 15 }],
        },
      ],
      PostToolUse: [],
    });
    setFlatDraft({
      SessionStart: [],
      PreInvocation: [],
      PostInvocation: [],
      Stop: [],
    });
    setDrawerOpen(true);
  };

  const openEditHook = (name: string, spec: HookSpec) => {
    setOriginalHookName(name);
    setHookName(name);
    setHookEnabled(spec.enabled !== false);
    setGroupedDraft({
      PreToolUse: spec.PreToolUse ? JSON.parse(JSON.stringify(spec.PreToolUse)) : [],
      PostToolUse: spec.PostToolUse ? JSON.parse(JSON.stringify(spec.PostToolUse)) : [],
    });
    setFlatDraft({
      SessionStart: spec.SessionStart ? JSON.parse(JSON.stringify(spec.SessionStart)) : [],
      PreInvocation: spec.PreInvocation ? JSON.parse(JSON.stringify(spec.PreInvocation)) : [],
      PostInvocation: spec.PostInvocation ? JSON.parse(JSON.stringify(spec.PostInvocation)) : [],
      Stop: spec.Stop ? JSON.parse(JSON.stringify(spec.Stop)) : [],
    });
    setDrawerOpen(true);
  };

  const handleSaveHook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBundle) return;
    setBusy(true);
    try {
      const spec: HookSpec = {
        enabled: hookEnabled,
      };
      for (const evt of GROUPED_EVENTS) {
        if (groupedDraft[evt].length > 0) {
          spec[evt] = groupedDraft[evt];
        }
      }
      for (const evt of FLAT_EVENTS) {
        if (flatDraft[evt].length > 0) {
          spec[evt] = flatDraft[evt];
        }
      }

      await forgeBridge.callTool('forge_save_hook', {
        ...scopeArgs,
        target: activeBundle.target,
        pluginDir: activeBundle.pluginDir,
        hookName,
        originalName: originalHookName,
        spec,
      });
      notify('success', `Saved hook "${hookName}".`);
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHook = async (name: string, currentEnabled: boolean) => {
    if (!activeBundle || activeBundle.isBuiltin) return;
    setBusy(true);
    try {
      await forgeBridge.callTool('forge_toggle_hook', {
        ...scopeArgs,
        target: activeBundle.target,
        pluginDir: activeBundle.pluginDir,
        hookName: name,
        enabled: !currentEnabled,
      });
      notify('success', `${!currentEnabled ? 'Enabled' : 'Disabled'} hook "${name}".`);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteHook = async (name: string) => {
    if (!activeBundle) return;
    try {
      await forgeBridge.callTool('forge_delete_hook', {
        ...scopeArgs,
        target: activeBundle.target,
        pluginDir: activeBundle.pluginDir,
        hookName: name,
      });
      notify('success', `Deleted hook "${name}".`);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleSaveRaw = async () => {
    if (!activeBundle) return;
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{ count: number }>('forge_save_hooks_raw', {
        ...scopeArgs,
        target: activeBundle.target,
        pluginDir: activeBundle.pluginDir,
        rawJson,
      });
      notify('success', `Saved hooks.json (${res.count} hook(s)).`);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-stack">
      <div className="section-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="select"
            style={{ width: 'auto', minWidth: 220 }}
            value={activeBundle ? bundleKey(activeBundle) : 'scope::'}
            onChange={(e) => setSelectedBundleKey(e.target.value)}
          >
            {state.hookBundles.map((b) => (
              <option key={bundleKey(b)} value={bundleKey(b)}>
                {b.label} ({Object.keys(b.hooks).length})
              </option>
            ))}
          </select>

          <div className="filter-pills">
            <button
              className={`filter-pill ${mode === 'visual' ? 'active' : ''}`}
              onClick={() => setMode('visual')}
            >
              Visual Builder
            </button>
            <button
              className={`filter-pill ${mode === 'raw' ? 'active' : ''}`}
              onClick={() => setMode('raw')}
            >
              Raw hooks.json
            </button>
          </div>
        </div>

        {activeBundle && !activeBundle.isBuiltin && mode === 'visual' && (
          <button className="btn btn-primary" onClick={openNewHook}>
            <PlusIcon />
            New Hook
          </button>
        )}
      </div>

      {activeBundle && (
        <div className="path-chip">
          File: {activeBundle.filePath} {activeBundle.exists ? '' : '(will be created on save)'}
        </div>
      )}

      {mode === 'raw' ? (
        <div className="card">
          <textarea
            className="textarea textarea-mono"
            rows={18}
            readOnly={Boolean(activeBundle?.isBuiltin)}
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
          />
          {!activeBundle?.isBuiltin && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn btn-primary" disabled={busy} onClick={handleSaveRaw}>
                {busy ? 'Validating & Saving...' : 'Validate & Save hooks.json'}
              </button>
            </div>
          )}
        </div>
      ) : hookEntries.length === 0 ? (
        <EmptyState
          title="No lifecycle hooks defined here"
          description="Add command hooks for SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation, or Stop events."
          action={
            activeBundle &&
            !activeBundle.isBuiltin && (
              <button className="btn btn-primary" onClick={openNewHook}>
                <PlusIcon />
                New Hook
              </button>
            )
          }
        />
      ) : (
        <div className="card-grid">
          {hookEntries.map(([name, spec]) => {
            const isEnabled = spec.enabled !== false;
            const activeEvents = [...GROUPED_EVENTS, ...FLAT_EVENTS].filter(
              (evt) => Array.isArray(spec[evt]) && (spec[evt] as unknown[]).length > 0
            );

            return (
              <div className="card" key={name}>
                <div className="card-header">
                  <div className="card-title-group">
                    <div className="card-title">
                      <span>{name}</span>
                      <span className={`badge ${isEnabled ? 'badge-success' : 'badge-warning'}`}>
                        {isEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                  </div>
                  {!activeBundle?.isBuiltin && (
                    <button
                      type="button"
                      className={`switch ${isEnabled ? 'on' : ''}`}
                      disabled={busy}
                      onClick={() => handleToggleHook(name, isEnabled)}
                    >
                      <span className="switch-knob" />
                    </button>
                  )}
                </div>

                <div className="card-meta">
                  {activeEvents.map((evt) => (
                    <span className="badge badge-info" key={evt}>
                      {evt}
                    </span>
                  ))}
                </div>

                <div className="code-block">{JSON.stringify(spec, null, 2)}</div>

                {!activeBundle?.isBuiltin && (
                  <div className="card-footer">
                    <button className="btn btn-sm" onClick={() => openEditHook(name, spec)}>
                      <EditIcon />
                      Edit
                    </button>
                    <ConfirmDeleteButton onConfirm={() => handleDeleteHook(name)} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {drawerOpen && (
        <Drawer
          title={originalHookName ? `Edit Hook: ${originalHookName}` : 'New Hook'}
          onClose={() => setDrawerOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setDrawerOpen(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="hook-form" type="submit" disabled={busy}>
                {busy ? 'Saving...' : 'Save Hook'}
              </button>
            </>
          }
        >
          <form id="hook-form" className="form-grid" onSubmit={handleSaveHook}>
            <div className="form-row">
              <div className="field">
                <label>Hook Name</label>
                <input
                  className="input"
                  required
                  placeholder="lint-checker"
                  value={hookName}
                  onChange={(e) => setHookName(e.target.value)}
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={hookEnabled}
                    onChange={(e) => setHookEnabled(e.target.checked)}
                  />
                  Hook enabled (`&quot;enabled&quot;`)
                </label>
              </div>
            </div>

            {GROUPED_EVENTS.map((evt) => (
              <div className="card" key={evt}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{evt} (Tool Matcher Groups)</strong>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setGroupedDraft({
                        ...groupedDraft,
                        [evt]: [
                          ...groupedDraft[evt],
                          {
                            matcher: 'run_command',
                            hooks: [{ type: 'command', command: '', timeout: 30 }],
                          },
                        ],
                      })
                    }
                  >
                    <PlusIcon />
                    Add Group
                  </button>
                </div>

                {groupedDraft[evt].map((grp, gIdx) => (
                  <div
                    key={gIdx}
                    style={{
                      padding: 10,
                      borderRadius: 6,
                      background: 'var(--bg-1)',
                      border: '1px solid var(--bd-2)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div className="kv-row">
                      <input
                        className="input"
                        placeholder="Matcher regex (e.g. run_command or *)"
                        value={grp.matcher}
                        onChange={(e) => {
                          const next = [...groupedDraft[evt]];
                          next[gIdx] = { ...next[gIdx], matcher: e.target.value };
                          setGroupedDraft({ ...groupedDraft, [evt]: next });
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const next = [...groupedDraft[evt]];
                          next[gIdx] = {
                            ...next[gIdx],
                            hooks: [
                              ...next[gIdx].hooks,
                              { type: 'command', command: '', timeout: 30 },
                            ],
                          };
                          setGroupedDraft({ ...groupedDraft, [evt]: next });
                        }}
                      >
                        + Command
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() =>
                          setGroupedDraft({
                            ...groupedDraft,
                            [evt]: groupedDraft[evt].filter((_, i) => i !== gIdx),
                          })
                        }
                      >
                        Remove Group
                      </button>
                    </div>

                    {grp.hooks.map((h, hIdx) => (
                      <div className="kv-row" key={hIdx}>
                        <input
                          className="input"
                          required
                          placeholder="Command (e.g. ./scripts/lint.sh)"
                          value={h.command}
                          onChange={(e) => {
                            const next = [...groupedDraft[evt]];
                            const handlers = [...next[gIdx].hooks];
                            handlers[hIdx] = { ...handlers[hIdx], command: e.target.value };
                            next[gIdx] = { ...next[gIdx], hooks: handlers };
                            setGroupedDraft({ ...groupedDraft, [evt]: next });
                          }}
                        />
                        <input
                          className="input"
                          type="number"
                          min={1}
                          placeholder="Timeout (s)"
                          value={h.timeout ?? 30}
                          onChange={(e) => {
                            const next = [...groupedDraft[evt]];
                            const handlers = [...next[gIdx].hooks];
                            handlers[hIdx] = {
                              ...handlers[hIdx],
                              timeout: Number(e.target.value) || 30,
                            };
                            next[gIdx] = { ...next[gIdx], hooks: handlers };
                            setGroupedDraft({ ...groupedDraft, [evt]: next });
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            const next = [...groupedDraft[evt]];
                            next[gIdx] = {
                              ...next[gIdx],
                              hooks: next[gIdx].hooks.filter((_, i) => i !== hIdx),
                            };
                            setGroupedDraft({ ...groupedDraft, [evt]: next });
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}

            {FLAT_EVENTS.map((evt) => (
              <div className="card" key={evt}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{evt} (Flat Handlers)</strong>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setFlatDraft({
                        ...flatDraft,
                        [evt]: [...flatDraft[evt], { type: 'command', command: '', timeout: 30 }],
                      })
                    }
                  >
                    <PlusIcon />
                    Add Handler
                  </button>
                </div>

                {flatDraft[evt].map((h, hIdx) => (
                  <div className="kv-row" key={hIdx}>
                    <input
                      className="input"
                      required
                      placeholder="Command"
                      value={h.command}
                      onChange={(e) => {
                        const next = [...flatDraft[evt]];
                        next[hIdx] = { ...next[hIdx], command: e.target.value };
                        setFlatDraft({ ...flatDraft, [evt]: next });
                      }}
                    />
                    <input
                      className="input"
                      type="number"
                      min={1}
                      placeholder="Timeout (s)"
                      value={h.timeout ?? 30}
                      onChange={(e) => {
                        const next = [...flatDraft[evt]];
                        next[hIdx] = { ...next[hIdx], timeout: Number(e.target.value) || 30 };
                        setFlatDraft({ ...flatDraft, [evt]: next });
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setFlatDraft({
                          ...flatDraft,
                          [evt]: flatDraft[evt].filter((_, i) => i !== hIdx),
                        })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </form>
        </Drawer>
      )}
    </div>
  );
};
