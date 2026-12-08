import React, { useEffect, useState } from 'react';
import type { ForgeStateResponse, JsonConfigFile, JsonConfigPathEntry } from '../../server/types';
import { forgeBridge } from '../api';
import { PlusIcon, TrashIcon } from '../components/Icons';

interface ViewProps {
  state: ForgeStateResponse;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

const EntryListEditor: React.FC<{
  title: string;
  hint: string;
  entries: JsonConfigPathEntry[];
  onChange: (next: JsonConfigPathEntry[]) => void;
}> = ({ title, hint, entries, onChange }) => {
  const addEntry = () => onChange([...entries, { path: '' }]);

  const updateRow = (idx: number, patch: Partial<JsonConfigPathEntry>) => {
    const next = [...entries];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div>
          <strong>{title}</strong>
          <div className="field-hint">{hint}</div>
        </div>
        <button type="button" className="btn btn-sm" onClick={addEntry}>
          <PlusIcon />
          Add Path
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="field-hint">No entries configured.</div>
      ) : (
        <div className="form-grid">
          {entries.map((entry, idx) => (
            <div
              key={idx}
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
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  placeholder="Path (~/shared-plugins, /abs/path, or repo-relative/path)"
                  value={entry.path}
                  onChange={(e) => updateRow(idx, { path: e.target.value })}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onChange(entries.filter((_, i) => i !== idx))}
                >
                  <TrashIcon />
                </button>
              </div>
              <div className="form-row">
                <div className="field">
                  <label>include_only (comma-separated, optional)</label>
                  <input
                    className="input"
                    placeholder="plugin-a, plugin-b"
                    value={(entry.include_only || []).join(', ')}
                    onChange={(e) => {
                      const list = e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean);
                      updateRow(idx, { include_only: list.length ? list : undefined });
                    }}
                  />
                </div>
                <div className="field">
                  <label>exclude (comma-separated regex/names, optional)</label>
                  <input
                    className="input"
                    placeholder="experimental-.*"
                    value={(entry.exclude || []).join(', ')}
                    onChange={(e) => {
                      const list = e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean);
                      updateRow(idx, { exclude: list.length ? list : undefined });
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const PathsView: React.FC<ViewProps> = ({ state, onRefresh, notify }) => {
  const [kind, setKind] = useState<'plugins' | 'skills'>('plugins');
  const [draft, setDraft] = useState<JsonConfigFile>({ inherits: [], entries: [] });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(kind === 'plugins' ? state.pluginsJson : state.skillsJson);
  }, [kind, state.pluginsJson, state.skillsJson]);

  const handleSave = async () => {
    setBusy(true);
    try {
      await forgeBridge.callTool('forge_save_json_config', {
        scope: state.scope,
        workspacePath: state.activeWorkspace,
        kind,
        config: draft,
      });
      notify('success', `Saved ${kind}.json.`);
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
        <div className="filter-pills">
          <button
            className={`filter-pill ${kind === 'plugins' ? 'active' : ''}`}
            onClick={() => setKind('plugins')}
          >
            plugins.json
          </button>
          <button
            className={`filter-pill ${kind === 'skills' ? 'active' : ''}`}
            onClick={() => setKind('skills')}
          >
            skills.json
          </button>
        </div>

        <button className="btn btn-primary" disabled={busy} onClick={handleSave}>
          {busy ? 'Saving...' : `Save ${kind}.json`}
        </button>
      </div>

      <div className="banner banner-info">
        <span>
          Register shared folders outside default discovery paths using <code>entries</code>{' '}
          (scanned 1 level deep) or inherit another manifest with <code>inherits</code>.
        </span>
      </div>

      <EntryListEditor
        title="entries — External Directories"
        hint="Folders containing customization subdirectories (e.g. ~/team-plugins or tools/agents/skills)."
        entries={draft.entries}
        onChange={(entries) => setDraft({ ...draft, entries })}
      />

      <EntryListEditor
        title="inherits — Shared JSON Manifests"
        hint={`Paths to other ${kind}.json files to merge into this scope.`}
        entries={draft.inherits}
        onChange={(inherits) => setDraft({ ...draft, inherits })}
      />
    </div>
  );
};
