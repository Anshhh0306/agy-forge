import React, { useState } from 'react';
import type {
  PluginSummary,
  PrebuiltMcpOption,
  RuntimeHealthStatus,
  ScopeKind,
} from '../../server/types';
import { forgeBridge } from '../api';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  PackageIcon,
  TerminalIcon,
  TrashIcon,
} from './Icons';

export interface ModalProps {
  title: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({ title, onClose, footer, children }) => (
  <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <div className="modal" role="dialog" aria-modal="true">
      <div className="panel-header">
        <div className="panel-title">{title}</div>
        <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </div>
      <div className="panel-body">{children}</div>
      {footer && <div className="panel-footer">{footer}</div>}
    </div>
  </div>
);

export const Drawer: React.FC<ModalProps> = ({ title, onClose, footer, children }) => (
  <div className="drawer-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <div className="drawer" role="dialog" aria-modal="true">
      <div className="panel-header">
        <div className="panel-title">{title}</div>
        <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </div>
      <div className="panel-body">{children}</div>
      {footer && <div className="panel-footer">{footer}</div>}
    </div>
  </div>
);

export const ConfirmDeleteButton: React.FC<{
  onConfirm: () => Promise<void> | void;
  disabled?: boolean;
  label?: string;
  confirmLabel?: string;
}> = ({ onConfirm, disabled, label = 'Delete', confirmLabel = 'Confirm' }) => {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (confirming) {
    return (
      <div style={{ display: 'inline-flex', gap: 4 }}>
        <button
          className="btn btn-danger btn-sm"
          disabled={busy || disabled}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
              setConfirming(false);
            }
          }}
        >
          {busy ? 'Removing...' : confirmLabel}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <button
      className="btn btn-ghost btn-sm"
      disabled={disabled}
      onClick={() => setConfirming(true)}
      title={label}
    >
      <TrashIcon />
      {label}
    </button>
  );
};

export const TargetSelector: React.FC<{
  target: 'scope' | 'plugin';
  pluginDir: string;
  userPlugins: PluginSummary[];
  scopeLabel: string;
  disabled?: boolean;
  onChange: (target: 'scope' | 'plugin', pluginDir: string) => void;
}> = ({ target, pluginDir, userPlugins, scopeLabel, disabled, onChange }) => {
  const value = target === 'scope' ? '__scope__' : pluginDir;
  return (
    <select
      className="select"
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const v = e.target.value;
        if (v === '__scope__') {
          onChange('scope', '');
        } else {
          onChange('plugin', v);
        }
      }}
    >
      <option value="__scope__">{scopeLabel}</option>
      {userPlugins.map((p) => (
        <option key={p.dir} value={p.dir}>
          Plugin: {p.displayName || p.name} ({p.dir})
        </option>
      ))}
    </select>
  );
};

export const EmptyState: React.FC<{
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ title, description, action }) => (
  <div className="empty-state">
    <strong style={{ color: 'var(--fg-1)' }}>{title}</strong>
    <span style={{ maxWidth: 460 }}>{description}</span>
    {action}
  </div>
);

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand inside sandboxed iframe
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export const CopyCommandButton: React.FC<{
  command: string;
  label?: string;
}> = ({ command, label = 'Copy Command' }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(command);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() => void handleCopy()}
      title="Copy terminal command to clipboard"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? 'Copied!' : label}
    </button>
  );
};

export const OpenTerminalButton: React.FC<{
  dirPath: string;
  label?: string;
  onNotify?: (kind: 'success' | 'error' | 'info', msg: string) => void;
}> = ({ dirPath, label = 'Open Terminal', onNotify }) => {
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);

  const handleOpen = async () => {
    setOpening(true);
    try {
      const res = await forgeBridge.callTool<{ opened: boolean; launcher: string; path: string }>(
        'forge_open_terminal',
        { path: dirPath }
      );
      if (res.opened) {
        setOpened(true);
        setTimeout(() => setOpened(false), 2000);
        onNotify?.('info', `Opened ${res.launcher} in ${res.path}`);
      }
    } catch (err) {
      onNotify?.('error', (err as Error).message);
    } finally {
      setOpening(false);
    }
  };

  return (
    <button
      type="button"
      className="btn btn-sm"
      disabled={opening}
      onClick={() => void handleOpen()}
      title={`Open native terminal in ${dirPath}`}
    >
      {opened ? <CheckIcon /> : <TerminalIcon />}
      {opening ? 'Opening...' : opened ? 'Opened!' : label}
    </button>
  );
};

export const PrebuiltMcpActionButton: React.FC<{
  prebuilt: PrebuiltMcpOption;
  pluginDir: string;
  scopeArgs: { scope: ScopeKind; workspacePath?: string };
  onApplied: () => Promise<void> | void;
  onNotify?: (kind: 'success' | 'error' | 'info', msg: string) => void;
}> = ({ prebuilt, pluginDir, scopeArgs, onApplied, onNotify }) => {
  const [busy, setBusy] = useState(false);
  const [showModal, setShowModal] = useState(false);

  const buildEnvDefaults = () => {
    const init: Record<string, string> = {};
    for (const ev of prebuilt.envVars) {
      init[ev.name] = ev.default ?? '';
    }
    return init;
  };
  const buildHeaderDefaults = () => {
    const init: Record<string, string> = {};
    for (const hd of prebuilt.headers) {
      init[hd.name] = hd.default ?? '';
    }
    return init;
  };

  const [envValues, setEnvValues] = useState<Record<string, string>>(buildEnvDefaults);
  const [headerValues, setHeaderValues] = useState<Record<string, string>>(buildHeaderDefaults);

  const applyNow = async (
    env?: Record<string, string>,
    headers?: Record<string, string>
  ) => {
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{
        serverName: string;
        commandPreview: string;
      }>('forge_apply_prebuilt_mcp', {
        ...scopeArgs,
        dir: pluginDir,
        serverName: prebuilt.serverName,
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      });
      setShowModal(false);
      onNotify?.(
        'success',
        `Switched "${res.serverName}" to prebuilt package (${res.commandPreview}). Refresh MCP Servers in Antigravity to reload.`
      );
      await onApplied();
    } catch (err) {
      onNotify?.('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleClick = () => {
    if (prebuilt.requiresUserInput) {
      setEnvValues(buildEnvDefaults());
      setHeaderValues(buildHeaderDefaults());
      setShowModal(true);
    } else {
      void applyNow();
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={busy}
        onClick={handleClick}
        title={`Switch mcp_config.json to official server.json package: ${prebuilt.commandPreview}`}
      >
        <PackageIcon />
        {busy ? 'Switching...' : `Use Prebuilt (${prebuilt.label})`}
      </button>

      {showModal && (
        <Modal
          title={`Configure Prebuilt MCP (${prebuilt.packageName})`}
          onClose={() => setShowModal(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setShowModal(false)}>
                Cancel
              </button>
              <button
                type="submit"
                form={`prebuilt-mcp-form-${pluginDir}-${prebuilt.serverName}`}
                className="btn btn-primary"
                disabled={busy}
              >
                {busy ? 'Applying...' : 'Switch to Prebuilt Package'}
              </button>
            </>
          }
        >
          <form
            id={`prebuilt-mcp-form-${pluginDir}-${prebuilt.serverName}`}
            className="form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              const filteredEnv: Record<string, string> = {};
              for (const ev of prebuilt.envVars) {
                if (envValues[ev.name]) filteredEnv[ev.name] = envValues[ev.name];
              }
              const filteredHeaders: Record<string, string> = {};
              for (const hd of prebuilt.headers) {
                if (headerValues[hd.name]) filteredHeaders[hd.name] = headerValues[hd.name];
              }
              void applyNow(filteredEnv, filteredHeaders);
            }}
          >
            <div className="banner banner-info">
              <span>
                Declared in <code>server.json</code> by the repository author:
              </span>
            </div>
            <div className="code-block">{prebuilt.commandPreview}</div>

            {prebuilt.envVars.map((ev) => (
              <div className="field" key={ev.name}>
                <label>
                  {ev.name} {ev.isRequired ? '(required)' : '(optional)'}
                </label>
                <input
                  className="input"
                  type={ev.isSecret ? 'password' : 'text'}
                  required={Boolean(ev.isRequired)}
                  placeholder={ev.description || `Value for ${ev.name}`}
                  value={envValues[ev.name] ?? ''}
                  onChange={(e) =>
                    setEnvValues((prev) => ({ ...prev, [ev.name]: e.target.value }))
                  }
                />
                {ev.description && <span className="field-hint">{ev.description}</span>}
              </div>
            ))}

            {prebuilt.headers.map((hd) => (
              <div className="field" key={hd.name}>
                <label>
                  Header: {hd.name} {hd.isRequired ? '(required)' : '(optional)'}
                </label>
                <input
                  className="input"
                  type={hd.isSecret ? 'password' : 'text'}
                  required={Boolean(hd.isRequired)}
                  placeholder={hd.description || `Header value for ${hd.name}`}
                  value={headerValues[hd.name] ?? ''}
                  onChange={(e) =>
                    setHeaderValues((prev) => ({ ...prev, [hd.name]: e.target.value }))
                  }
                />
                {hd.description && <span className="field-hint">{hd.description}</span>}
              </div>
            ))}
          </form>
        </Modal>
      )}
    </>
  );
};

export function healthStatusLabel(status?: RuntimeHealthStatus): string {
  if (status === 'needs_build') return 'Needs Build';
  if (status === 'missing_runtime') return 'Missing Runtime';
  if (status === 'platform_warning') return 'Windows Warning';
  return 'Healthy';
}

export const RuntimeHealthBanner: React.FC<{
  title?: string;
  reasons: string[];
  suggestedCommand?: string;
  workingDir?: string;
  prebuiltOption?: PrebuiltMcpOption;
  pluginDir?: string;
  scopeArgs?: { scope: ScopeKind; workspacePath?: string };
  onPrebuiltApplied?: () => Promise<void> | void;
  onNotify?: (kind: 'success' | 'error' | 'info', msg: string) => void;
  onDismiss?: () => void;
  compact?: boolean;
}> = ({
  title,
  reasons,
  suggestedCommand,
  workingDir,
  prebuiltOption,
  pluginDir,
  scopeArgs,
  onPrebuiltApplied,
  onNotify,
  onDismiss,
  compact,
}) => (
  <div
    className="banner banner-warning"
    style={{
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: compact ? 6 : 8,
      ...(compact ? { margin: 0 } : {}),
    }}
  >
    {(title || onDismiss) && (
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        {title && <strong>{title}</strong>}
        {onDismiss && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </div>
    )}
    <div style={{ display: 'grid', gap: compact ? 2 : 4, ...(compact ? { fontSize: '0.85em' } : {}) }}>
      {reasons.map((r, idx) => (
        <div key={`${r}-${idx}`}>{compact ? r : `• ${r}`}</div>
      ))}
    </div>
    {prebuiltOption && (
      <div
        style={{
          display: 'flex',
          gap: compact ? 6 : 8,
          alignItems: 'center',
          flexWrap: 'wrap',
          ...(compact
            ? { fontSize: '0.84em' }
            : { paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.1)' }),
        }}
      >
        <span style={{ flex: 1, minWidth: compact ? 160 : 200, fontSize: compact ? undefined : '0.88em' }}>
          {compact ? (
            <>
              <code>server.json</code> prebuilt: <code>{prebuiltOption.commandPreview}</code>
            </>
          ) : (
            <>
              Official prebuilt package in <code>server.json</code>:{' '}
              <code>{prebuiltOption.commandPreview}</code>
            </>
          )}
        </span>
        {pluginDir && scopeArgs && onPrebuiltApplied && (
          <PrebuiltMcpActionButton
            key={`${pluginDir}-${prebuiltOption.serverName}`}
            prebuilt={prebuiltOption}
            pluginDir={pluginDir}
            scopeArgs={scopeArgs}
            onApplied={onPrebuiltApplied}
            onNotify={onNotify}
          />
        )}
      </div>
    )}
    {(suggestedCommand || workingDir) && (
      <div style={{ display: 'flex', gap: compact ? 6 : 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {suggestedCommand &&
          (compact ? (
            <code style={{ flex: 1, minWidth: 180, fontSize: '0.8em', wordBreak: 'break-all' }}>
              {suggestedCommand}
            </code>
          ) : (
            <div className="code-block" style={{ flex: 1, minWidth: 220, margin: 0 }}>
              {suggestedCommand}
            </div>
          ))}
        <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
          {suggestedCommand && <CopyCommandButton command={suggestedCommand} />}
          {workingDir && <OpenTerminalButton dirPath={workingDir} onNotify={onNotify} />}
        </div>
      </div>
    )}
  </div>
);
