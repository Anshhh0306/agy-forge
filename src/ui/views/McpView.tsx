import React, { useMemo, useState } from 'react';
import type {
  ConvertReport,
  ExportMcpPromptsResult,
  ForgeStateResponse,
  McpProbeResult,
  McpServerEntry,
} from '../../server/types';
import { forgeBridge } from '../api';
import { ConvertIcon, EditIcon, PlayIcon, PlusIcon, SkillIcon } from '../components/Icons';
import {
  ConfirmDeleteButton,
  CopyCommandButton,
  EmptyState,
  Modal,
  RuntimeHealthBanner,
  TargetSelector,
} from '../components/Shared';

const SSE_URL_REGEX = /\/sse(?:$|[?#])/i;

function needsMcpConversion(srv: McpServerEntry): boolean {
  if (srv.legacySseWarning) return true;
  const raw = srv.config as Record<string, unknown>;
  if (
    'httpUrl' in raw ||
    'type' in raw ||
    'transportType' in raw ||
    'autoApprove' in raw ||
    'alwaysAllow' in raw ||
    'timeout' in raw ||
    'trust' in raw
  ) {
    return true;
  }
  const serialized = JSON.stringify(raw);
  return (
    serialized.includes('${CLAUDE_PLUGIN_ROOT}') ||
    serialized.includes('${CLAUDE_PLUGIN_DATA}') ||
    serialized.includes('${extensionPath}') ||
    serialized.includes('${EXTENSION_PATH}') ||
    serialized.includes('${workspaceFolder}')
  );
}

interface ViewProps {
  state: ForgeStateResponse;
  search: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

interface KvPair {
  key: string;
  value: string;
}

export const McpView: React.FC<ViewProps> = ({ state, search, onRefresh, notify }) => {
  const [filter, setFilter] = useState<'all' | 'user' | 'builtin'>('user');
  const [showFormModal, setShowFormModal] = useState(false);
  const [showJsonModal, setShowJsonModal] = useState(false);
  const [reloadNotice, setReloadNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probeByKey, setProbeByKey] = useState<
    Record<
      string,
      {
        loading: boolean;
        exporting?: boolean;
        result?: McpProbeResult;
        showTools?: boolean;
        showPrompts?: boolean;
      }
    >
  >({});

  // Add/edit server state
  const [originalName, setOriginalName] = useState<string | undefined>(undefined);
  const [target, setTarget] = useState<'scope' | 'plugin'>('scope');
  const [pluginDir, setPluginDir] = useState('');
  const [serverName, setServerName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<KvPair[]>([]);
  const [url, setUrl] = useState('');
  const [headerRows, setHeaderRows] = useState<KvPair[]>([]);

  // JSON import state
  const [jsonTarget, setJsonTarget] = useState<'scope' | 'plugin'>('scope');
  const [jsonPluginDir, setJsonPluginDir] = useState('');
  const [rawJson, setRawJson] = useState('');
  const [fallbackName, setFallbackName] = useState('');
  const [jsonOverwrite, setJsonOverwrite] = useState(true);
  const [jsonConvert, setJsonConvert] = useState(true);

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
    return state.mcpServers.filter((srv) => {
      if (filter === 'user' && srv.isBuiltin) return false;
      if (filter === 'builtin' && !srv.isBuiltin) return false;
      if (!q) return true;
      return (
        srv.name.toLowerCase().includes(q) ||
        (srv.pluginDir || '').toLowerCase().includes(q) ||
        (srv.config.command || '').toLowerCase().includes(q) ||
        (srv.config.url || '').toLowerCase().includes(q)
      );
    });
  }, [state.mcpServers, filter, search]);

  const openAddForm = () => {
    setOriginalName(undefined);
    setTarget('scope');
    setPluginDir('');
    setServerName('');
    setTransport('stdio');
    setCommand('');
    setArgsText('');
    setEnvRows([]);
    setUrl('');
    setHeaderRows([]);
    setShowFormModal(true);
  };

  const openEditForm = (entry: McpServerEntry) => {
    setOriginalName(entry.name);
    setTarget(entry.target);
    setPluginDir(entry.pluginDir || '');
    setServerName(entry.name);
    setTransport(entry.transport);
    setCommand(entry.config.command || '');
    setArgsText((entry.config.args || []).join('\n'));
    setEnvRows(
      Object.entries(entry.config.env || {}).map(([key, value]) => ({
        key,
        value: String(value),
      }))
    );
    setUrl(entry.config.url || entry.config.serverUrl || '');
    setHeaderRows(
      Object.entries(entry.config.headers || {}).map(([key, value]) => ({
        key,
        value: String(value),
      }))
    );
    setShowFormModal(true);
  };

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const config =
        transport === 'stdio'
          ? {
              command,
              ...(argsText.trim()
                ? {
                    args: argsText
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(Boolean),
                  }
                : {}),
              ...(envRows.some((r) => r.key.trim())
                ? {
                    env: Object.fromEntries(
                      envRows
                        .filter((r) => r.key.trim())
                        .map((r) => [r.key.trim(), r.value])
                    ),
                  }
                : {}),
            }
          : {
              url,
              ...(headerRows.some((r) => r.key.trim())
                ? {
                    headers: Object.fromEntries(
                      headerRows
                        .filter((r) => r.key.trim())
                        .map((r) => [r.key.trim(), r.value])
                    ),
                  }
                : {}),
            };

      const res = await forgeBridge.callTool<{ name: string; legacySseWarning?: boolean }>(
        'forge_save_mcp',
        {
          ...scopeArgs,
          target,
          pluginDir: target === 'plugin' ? pluginDir : undefined,
          name: serverName,
          originalName,
          config,
        }
      );

      notify('success', `Saved MCP server "${res.name}".`);
      if (res.legacySseWarning) {
        notify(
          'info',
          'Note: Antigravity uses Streamable HTTP (/mcp). Legacy /sse servers may require a stdio bridge like mcp-remote.'
        );
      }
      setReloadNotice(true);
      setShowFormModal(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        added: string[];
        updated: string[];
        skipped: string[];
        converted?: string[];
        warnings: string[];
      }>('forge_import_mcp_json', {
        ...scopeArgs,
        target: jsonTarget,
        pluginDir: jsonTarget === 'plugin' ? jsonPluginDir : undefined,
        rawJson,
        fallbackName: fallbackName || undefined,
        overwrite: jsonOverwrite,
        convertForAntigravity: jsonConvert,
      });

      const parts: string[] = [];
      if (res.added.length) parts.push(`Added: ${res.added.join(', ')}`);
      if (res.updated.length) parts.push(`Updated: ${res.updated.join(', ')}`);
      if (res.skipped.length) parts.push(`Skipped existing: ${res.skipped.join(', ')}`);
      if (res.converted && res.converted.length > 0) {
        parts.push(`Converted: ${res.converted.join(', ')}`);
      }
      notify('success', parts.join(' | ') || 'MCP JSON imported.');
      for (const w of res.warnings || []) {
        notify('info', w);
      }
      setReloadNotice(true);
      setShowJsonModal(false);
      setRawJson('');
      setFallbackName('');
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConvertMcp = async (entry: McpServerEntry) => {
    setBusy(true);
    try {
      const report = await forgeBridge.callTool<ConvertReport>('forge_convert_mcp', {
        ...scopeArgs,
        target: entry.target,
        pluginDir: entry.pluginDir,
        name: entry.name,
        dryRun: false,
      });
      notify('success', `${entry.name}: ${report.summary}`);
      setReloadNotice(true);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (entry: McpServerEntry) => {
    setBusy(true);
    try {
      await forgeBridge.callTool('forge_toggle_mcp', {
        ...scopeArgs,
        target: entry.target,
        pluginDir: entry.pluginDir,
        name: entry.name,
        enabled: !entry.enabled,
      });
      notify('success', `${!entry.enabled ? 'Enabled' : 'Disabled'} MCP server "${entry.name}".`);
      setReloadNotice(true);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (entry: McpServerEntry) => {
    try {
      await forgeBridge.callTool('forge_delete_mcp', {
        ...scopeArgs,
        target: entry.target,
        pluginDir: entry.pluginDir,
        name: entry.name,
      });
      notify('success', `Removed MCP server "${entry.name}".`);
      setReloadNotice(true);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const getServerKey = (srv: McpServerEntry) =>
    `${srv.target}-${srv.pluginDir || 'scope'}-${srv.name}`;

  const handleTestServer = async (entry: McpServerEntry) => {
    const key = getServerKey(entry);
    setProbeByKey((prev) => ({
      ...prev,
      [key]: { loading: true, result: prev[key]?.result, showTools: prev[key]?.showTools },
    }));
    try {
      const res = await forgeBridge.callTool<McpProbeResult>('forge_test_mcp', {
        ...scopeArgs,
        target: entry.target,
        pluginDir: entry.pluginDir,
        name: entry.name,
      });
      setProbeByKey((prev) => ({
        ...prev,
        [key]: { loading: false, result: res, showTools: false },
      }));
      if (res.ok) {
        notify(
          'success',
          `${entry.name}: Connected in ${res.durationMs}ms (${res.toolsCount} tool${res.toolsCount === 1 ? '' : 's'})`
        );
      } else {
        notify('error', `${entry.name}: ${res.error || 'Connection test failed.'}`);
      }
    } catch (err) {
      const msg = (err as Error).message;
      setProbeByKey((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          result: {
            ok: false,
            serverName: entry.name,
            transport: entry.transport,
            durationMs: 0,
            toolsCount: 0,
            tools: [],
            promptsCount: 0,
            prompts: [],
            error: msg,
          },
        },
      }));
      notify('error', `${entry.name}: ${msg}`);
    }
  };

  const handleExportPrompts = async (entry: McpServerEntry, overwrite = false) => {
    const key = getServerKey(entry);
    setProbeByKey((prev) => ({
      ...prev,
      [key]: { ...(prev[key] || { loading: false }), exporting: true },
    }));
    try {
      const res = await forgeBridge.callTool<ExportMcpPromptsResult>('forge_export_mcp_prompts', {
        ...scopeArgs,
        target: entry.target,
        pluginDir: entry.pluginDir,
        name: entry.name,
        overwrite,
      });
      const exportedSlugs = res.skills
        .filter((s) => s.action !== 'skipped')
        .map((s) => `/${s.slug}`);
      if (res.exportedCount > 0) {
        notify(
          'success',
          `Exported ${res.exportedCount} MCP prompt(s) as Antigravity skills (${exportedSlugs
            .slice(0, 4)
            .join(', ')}${exportedSlugs.length > 4 ? ', ...' : ''}). They now appear in the / slash menu!`
        );
      } else if (res.skippedCount > 0) {
        notify(
          'info',
          `All ${res.skippedCount} prompt skill(s) already exist (${res.skills
            .map((s) => `/${s.slug}`)
            .slice(0, 4)
            .join(', ')}).`
        );
      }
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setProbeByKey((prev) => ({
        ...prev,
        [key]: { ...(prev[key] || { loading: false }), exporting: false },
      }));
    }
  };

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
              {f === 'user' ? 'Configured / Custom' : f === 'all' ? 'All' : 'Built-in'}
            </button>
          ))}
        </div>

        <div className="toolbar-actions">
          <button className="btn btn-primary" onClick={openAddForm}>
            <PlusIcon />
            Add MCP Server
          </button>
          <button className="btn" onClick={() => setShowJsonModal(true)}>
            Quick Paste JSON
          </button>
        </div>
      </div>

      {reloadNotice && (
        <div className="banner banner-warning">
          <span>
            <strong>Reload reminder:</strong> Antigravity keeps already-running MCP servers alive
            until refreshed. Open <strong>Additional Options (...) &gt; MCP Servers</strong> to
            reload or pick up newly added tools.
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => setReloadNotice(false)}>
            Dismiss
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title="No MCP servers found"
          description="Add a local Stdio command or Streamable HTTP endpoint, or paste a standard mcpServers JSON snippet from a README."
          action={
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" onClick={openAddForm}>
                <PlusIcon />
                Add MCP Server
              </button>
              <button className="btn" onClick={() => setShowJsonModal(true)}>
                Quick Paste JSON
              </button>
            </div>
          }
        />
      ) : (
        <div className="card-grid">
          {filtered.map((srv) => {
            const envCount = Object.keys(srv.config.env || {}).length;
            const summary =
              srv.transport === 'http'
                ? srv.config.url || srv.config.serverUrl || ''
                : [srv.config.command, ...(srv.config.args || [])].filter(Boolean).join(' ');
            const isForgeSelf = srv.pluginDir === 'forge' && srv.name === 'forge';
            const srvKey = getServerKey(srv);
            const probe = probeByKey[srvKey];
            const probeCopyText = probe?.result
              ? [
                  `Server: ${srv.name}`,
                  probe.result.error ? `Error: ${probe.result.error}` : '',
                  probe.result.exitCode !== undefined && probe.result.exitCode !== null
                    ? `Exit code: ${probe.result.exitCode}`
                    : '',
                  probe.result.stderr ? `stderr:\n${probe.result.stderr}` : '',
                  probe.result.stdoutNoise ? `Non-JSON stdout:\n${probe.result.stdoutNoise}` : '',
                ]
                  .filter(Boolean)
                  .join('\n')
              : '';

            return (
              <div
                className="card"
                key={`${srvKey}-${srv.enabled}`}
              >
                <div className="card-header">
                  <div className="card-title-group">
                    <div className="card-title">
                      <span>{srv.name}</span>
                      <span className="badge badge-info">
                        {srv.transport === 'http' ? 'Streamable HTTP' : 'Stdio'}
                      </span>
                      {isForgeSelf && <span className="badge badge-success">Active (Connected)</span>}
                      {!srv.enabled && <span className="badge badge-warning">Stashed (Off)</span>}
                      {srv.legacySseWarning && (
                        <span className="badge badge-danger">/sse warning</span>
                      )}
                      {!srv.isBuiltin && !isForgeSelf && srv.health?.status === 'needs_build' && (
                        <span className="badge badge-warning">Needs Build</span>
                      )}
                      {!srv.isBuiltin && !isForgeSelf && srv.health?.status === 'missing_runtime' && (
                        <span className="badge badge-danger">Missing Runtime</span>
                      )}
                      {!srv.isBuiltin && !isForgeSelf && srv.health?.status === 'platform_warning' && (
                        <span className="badge badge-warning">Windows Warning</span>
                      )}
                    </div>
                    <div className="card-sub">
                      {srv.target === 'scope'
                        ? 'Scope mcp_config.json'
                        : `Plugin: ${srv.pluginDir}`}
                    </div>
                  </div>

                  {!srv.isBuiltin && !isForgeSelf && (
                    <button
                      type="button"
                      className={`switch ${srv.enabled ? 'on' : ''}`}
                      disabled={busy}
                      onClick={() => handleToggle(srv)}
                      title={
                        srv.enabled
                          ? 'Disable server (stashes entry safely in PLUGIN_DATA)'
                          : 'Re-enable server into mcp_config.json'
                      }
                    >
                      <span className="switch-knob" />
                    </button>
                  )}
                </div>

                <div className="code-block">{summary || '(no command/url)'}</div>

                {probe?.result && (
                  <div
                    className={`banner ${probe.result.ok ? 'banner-info' : 'banner-danger'}`}
                    style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6, margin: 0 }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <strong>
                        {probe.result.ok
                          ? `Connected (${probe.result.durationMs}ms) — ${probe.result.toolsCount} tool${
                              probe.result.toolsCount === 1 ? '' : 's'
                            }${
                              probe.result.promptsCount > 0
                                ? `, ${probe.result.promptsCount} prompt${
                                    probe.result.promptsCount === 1 ? '' : 's'
                                  }`
                                : ''
                            }`
                          : `Connection failed (${probe.result.durationMs}ms)`}
                      </strong>
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        {probe.result.ok && probe.result.tools.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() =>
                              setProbeByKey((prev) => ({
                                ...prev,
                                [srvKey]: { ...prev[srvKey], showTools: !prev[srvKey]?.showTools },
                              }))
                            }
                          >
                            {probe.showTools ? 'Hide Tools' : 'Show Tools'}
                          </button>
                        )}
                        {probe.result.ok && probe.result.prompts.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() =>
                              setProbeByKey((prev) => ({
                                ...prev,
                                [srvKey]: { ...prev[srvKey], showPrompts: !prev[srvKey]?.showPrompts },
                              }))
                            }
                          >
                            {probe.showPrompts ? 'Hide Prompts' : 'Show Prompts'}
                          </button>
                        )}
                        {probe.result.ok && probe.result.promptsCount > 0 && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={Boolean(probe.exporting)}
                            onClick={() => void handleExportPrompts(srv, false)}
                            title="Export these MCP prompts as Antigravity SKILL.md files so they appear in the / chat menu"
                          >
                            <SkillIcon size={13} />
                            {probe.exporting
                              ? 'Exporting...'
                              : `Export ${probe.result.promptsCount} Prompt${
                                  probe.result.promptsCount === 1 ? '' : 's'
                                } to / Skills`}
                          </button>
                        )}
                        {!probe.result.ok && probeCopyText && (
                          <CopyCommandButton command={probeCopyText} label="Copy Error" />
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            setProbeByKey((prev) => {
                              const next = { ...prev };
                              delete next[srvKey];
                              return next;
                            })
                          }
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>

                    {probe.result.ok && probe.result.serverInfo?.name && (
                      <div style={{ fontSize: '0.84em', opacity: 0.85 }}>
                        Server: <code>{probe.result.serverInfo.name}</code>
                        {probe.result.serverInfo.version ? ` v${probe.result.serverInfo.version}` : ''}
                      </div>
                    )}

                    {probe.result.ok && probe.showTools && probe.result.tools.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {probe.result.tools.map((t) => (
                          <span className="badge" key={t.name} title={t.description || t.name}>
                            {t.name}
                          </span>
                        ))}
                      </div>
                    )}

                    {probe.result.ok && probe.showPrompts && probe.result.prompts.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {probe.result.prompts.map((p) => (
                          <span
                            className="badge badge-info"
                            key={p.name}
                            title={p.description || p.title || p.name}
                          >
                            {p.name}
                          </span>
                        ))}
                      </div>
                    )}

                    {!probe.result.ok && probe.result.error && (
                      <div style={{ fontSize: '0.86em' }}>{probe.result.error}</div>
                    )}

                    {!probe.result.ok && probe.result.stderr && (
                      <div
                        className="code-block"
                        style={{ maxHeight: 140, overflowY: 'auto', margin: 0, fontSize: '0.8em' }}
                      >
                        {probe.result.stderr}
                      </div>
                    )}

                    {!probe.result.ok && probe.result.stdoutNoise && (
                      <div
                        className="code-block"
                        style={{ maxHeight: 100, overflowY: 'auto', margin: 0, fontSize: '0.8em' }}
                      >
                        Non-JSON stdout:{'\n'}
                        {probe.result.stdoutNoise}
                      </div>
                    )}

                    {!probe.result.ok && probe.result.hints && probe.result.hints.length > 0 && (
                      <div style={{ display: 'grid', gap: 2, fontSize: '0.84em' }}>
                        {probe.result.hints.map((h, idx) => (
                          <span key={`${h}-${idx}`}>• {h}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {!srv.isBuiltin && !isForgeSelf && srv.health && srv.health.status !== 'healthy' && (
                  <RuntimeHealthBanner
                    compact
                    reasons={srv.health.issues.map((iss) => iss.reason)}
                    suggestedCommand={srv.health.suggestedCommand}
                    workingDir={srv.health.workingDir}
                    prebuiltOption={
                      srv.target === 'plugin' && srv.pluginDir
                        ? srv.health.prebuiltOption
                        : undefined
                    }
                    pluginDir={srv.target === 'plugin' ? srv.pluginDir : undefined}
                    scopeArgs={scopeArgs}
                    onPrebuiltApplied={async () => {
                      setReloadNotice(true);
                      await onRefresh();
                    }}
                    onNotify={notify}
                  />
                )}

                <div className="card-meta">
                  {envCount > 0 && <span className="badge">{envCount} env var(s)</span>}
                  {srv.isBuiltin && <span className="badge">Built-in (Read-only)</span>}
                  {isForgeSelf && <span className="badge badge-info">Forge Backend</span>}
                </div>

                {!srv.isBuiltin && !isForgeSelf && (
                  <div className="card-footer">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {srv.enabled && (
                        <button
                          className="btn btn-sm"
                          disabled={busy || Boolean(probe?.loading)}
                          onClick={() => void handleTestServer(srv)}
                          title="Run live MCP initialize + tools/list probe and inspect startup stderr"
                        >
                          <PlayIcon />
                          {probe?.loading ? 'Testing...' : 'Test'}
                        </button>
                      )}
                      <button className="btn btn-sm" onClick={() => openEditForm(srv)}>
                        <EditIcon />
                        Edit
                      </button>
                      {needsMcpConversion(srv) && (
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => void handleConvertMcp(srv)}
                          title="Convert legacy /sse, foreign keys (httpUrl/type/autoApprove/timeout/trust), or Claude plugin variables for Antigravity"
                        >
                          <ConvertIcon />
                          Convert
                        </button>
                      )}
                    </div>
                    <ConfirmDeleteButton onConfirm={() => handleDelete(srv)} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showFormModal && (
        <Modal
          title={originalName ? `Edit MCP Server: ${originalName}` : 'Add MCP Server'}
          onClose={() => setShowFormModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowFormModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="mcp-form" type="submit" disabled={busy}>
                {busy ? 'Saving...' : 'Save MCP Server'}
              </button>
            </>
          }
        >
          <form id="mcp-form" className="form-grid" onSubmit={handleSaveServer}>
            <div className="field">
              <label>Config Destination</label>
              <TargetSelector
                target={target}
                pluginDir={pluginDir}
                userPlugins={userPlugins}
                scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} mcp_config.json`}
                disabled={Boolean(originalName)}
                onChange={(t, dir) => {
                  setTarget(t);
                  setPluginDir(dir);
                }}
              />
            </div>

            <div className="form-row">
              <div className="field">
                <label>Server Name</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. github-mcp or sqlite-helper"
                  value={serverName}
                  onChange={(e) => setServerName(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Transport</label>
                <select
                  className="select"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value === 'http' ? 'http' : 'stdio')}
                >
                  <option value="stdio">Stdio (Local command)</option>
                  <option value="http">Streamable HTTP (Remote URL)</option>
                </select>
              </div>
            </div>

            {transport === 'stdio' ? (
              <>
                <div className="field">
                  <label>Command</label>
                  <input
                    className="input"
                    required
                    placeholder="npx, node, python, uvx, or binary path"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Arguments (one argument per line)</label>
                  <textarea
                    className="textarea textarea-mono"
                    rows={3}
                    placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;C:\Projects"
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                  />
                </div>
                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label>Environment Variables</label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEnvRows([...envRows, { key: '', value: '' }])}
                    >
                      <PlusIcon />
                      Add Env Var
                    </button>
                  </div>
                  {envRows.map((row, idx) => (
                    <div className="kv-row" key={idx}>
                      <input
                        className="input"
                        placeholder="KEY"
                        value={row.key}
                        onChange={(e) => {
                          const next = [...envRows];
                          next[idx] = { ...next[idx], key: e.target.value };
                          setEnvRows(next);
                        }}
                      />
                      <input
                        className="input"
                        placeholder="value"
                        value={row.value}
                        onChange={(e) => {
                          const next = [...envRows];
                          next[idx] = { ...next[idx], value: e.target.value };
                          setEnvRows(next);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEnvRows(envRows.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label>Streamable HTTP Endpoint URL</label>
                  <input
                    className="input"
                    required
                    placeholder="https://mcp.example.com/mcp"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                  <span className="field-hint">
                    Antigravity uses Streamable HTTP (typically ending in <code>/mcp</code>).
                  </span>
                  {SSE_URL_REGEX.test(url.trim()) && (
                    <div className="banner banner-warning" style={{ marginTop: 6 }}>
                      <span>
                        Legacy <code>/sse</code> endpoint detected. Antigravity may not connect directly over SSE.
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const targetUrl = url.trim();
                          const headerArgs: string[] = [];
                          for (const r of headerRows) {
                            if (r.key.trim()) {
                              headerArgs.push('--header', `${r.key.trim()}: ${r.value}`);
                            }
                          }
                          setTransport('stdio');
                          setCommand('npx');
                          setArgsText(['-y', 'mcp-remote', targetUrl, ...headerArgs].join('\n'));
                        }}
                      >
                        <ConvertIcon />
                        Use npx mcp-remote bridge
                      </button>
                    </div>
                  )}
                </div>
                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label>HTTP Headers (optional)</label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setHeaderRows([...headerRows, { key: '', value: '' }])}
                    >
                      <PlusIcon />
                      Add Header
                    </button>
                  </div>
                  {headerRows.map((row, idx) => (
                    <div className="kv-row" key={idx}>
                      <input
                        className="input"
                        placeholder="Authorization"
                        value={row.key}
                        onChange={(e) => {
                          const next = [...headerRows];
                          next[idx] = { ...next[idx], key: e.target.value };
                          setHeaderRows(next);
                        }}
                      />
                      <input
                        className="input"
                        placeholder="Bearer ..."
                        value={row.value}
                        onChange={(e) => {
                          const next = [...headerRows];
                          next[idx] = { ...next[idx], value: e.target.value };
                          setHeaderRows(next);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setHeaderRows(headerRows.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </form>
        </Modal>
      )}

      {showJsonModal && (
        <Modal
          title="Quick Paste MCP JSON Snippet"
          onClose={() => setShowJsonModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowJsonModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="mcp-json-form" type="submit" disabled={busy}>
                {busy ? 'Importing...' : 'Merge into Config'}
              </button>
            </>
          }
        >
          <form id="mcp-json-form" className="form-grid" onSubmit={handleImportJson}>
            <div className="field">
              <label>Config Destination</label>
              <TargetSelector
                target={jsonTarget}
                pluginDir={jsonPluginDir}
                userPlugins={userPlugins}
                scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} mcp_config.json`}
                onChange={(t, dir) => {
                  setJsonTarget(t);
                  setJsonPluginDir(dir);
                }}
              />
            </div>

            <div className="field">
              <label>Paste JSON / JSONC</label>
              <textarea
                className="textarea textarea-mono"
                required
                rows={9}
                placeholder={`{\n  "mcpServers": {\n    "context7": {\n      "command": "npx",\n      "args": ["-y", "@upstash/context7-mcp"]\n    }\n  }\n}`}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
              />
              <span className="field-hint">
                Accepts full <code>{`{"mcpServers": {...}}`}</code>, named server objects, or a
                single unnamed server object.
              </span>
            </div>

            <div className="field">
              <label>Fallback Server Name (only needed for unnamed single-server snippets)</label>
              <input
                className="input"
                placeholder="imported-server"
                value={fallbackName}
                onChange={(e) => setFallbackName(e.target.value)}
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={jsonConvert}
                onChange={(e) => setJsonConvert(e.target.checked)}
              />
              Convert for Antigravity (normalize keys, ${'{'}PLUGIN_ROOT{'}'}, &amp; /sse → mcp-remote bridge)
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={jsonOverwrite}
                onChange={(e) => setJsonOverwrite(e.target.checked)}
              />
              Overwrite servers with matching names
            </label>
          </form>
        </Modal>
      )}
    </div>
  );
};
