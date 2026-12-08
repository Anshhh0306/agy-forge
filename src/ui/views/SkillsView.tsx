import React, { useMemo, useState } from 'react';
import type { ConvertReport, ForgeStateResponse, SkillEntry } from '../../server/types';
import { forgeBridge } from '../api';
import { ConvertIcon, EditIcon, FolderIcon, GitIcon, PlusIcon } from '../components/Icons';
import {
  ConfirmDeleteButton,
  Drawer,
  EmptyState,
  Modal,
  TargetSelector,
} from '../components/Shared';

interface ViewProps {
  state: ForgeStateResponse;
  search: string;
  onRefresh: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', msg: string) => void;
}

export const SkillsView: React.FC<ViewProps> = ({ state, search, onRefresh, notify }) => {
  const [filter, setFilter] = useState<'user' | 'all' | 'builtin'>('user');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showGitModal, setShowGitModal] = useState(false);
  const [showLocalModal, setShowLocalModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readOnlySkill, setReadOnlySkill] = useState<SkillEntry | null>(null);

  // Skill editor state
  const [target, setTarget] = useState<'scope' | 'plugin'>('scope');
  const [pluginDir, setPluginDir] = useState('');
  const [originalSlug, setOriginalSlug] = useState<string | undefined>(undefined);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');

  // Git import state
  const [gitUrl, setGitUrl] = useState('');
  const [gitBranch, setGitBranch] = useState('');
  const [gitSubpath, setGitSubpath] = useState('');
  const [gitSlug, setGitSlug] = useState('');
  const [gitTarget, setGitTarget] = useState<'scope' | 'plugin'>('scope');
  const [gitPluginDir, setGitPluginDir] = useState('');
  const [gitOverwrite, setGitOverwrite] = useState(false);
  const [gitConvert, setGitConvert] = useState(true);
  const [gitRewriteRefs, setGitRewriteRefs] = useState(false);

  // Local import state
  const [localPath, setLocalPath] = useState('');
  const [localSlug, setLocalSlug] = useState('');
  const [localTarget, setLocalTarget] = useState<'scope' | 'plugin'>('scope');
  const [localPluginDir, setLocalPluginDir] = useState('');
  const [localOverwrite, setLocalOverwrite] = useState(false);
  const [localConvert, setLocalConvert] = useState(true);
  const [localRewriteRefs, setLocalRewriteRefs] = useState(false);
  const [drawerRewriteRefs, setDrawerRewriteRefs] = useState(false);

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
    return state.skills.filter((sk) => {
      if (filter === 'user' && sk.isBuiltin) return false;
      if (filter === 'builtin' && !sk.isBuiltin) return false;
      if (!q) return true;
      return (
        sk.slug.toLowerCase().includes(q) ||
        sk.name.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q) ||
        (sk.pluginDir || '').toLowerCase().includes(q)
      );
    });
  }, [state.skills, filter, search]);

  const openNewSkill = () => {
    setReadOnlySkill(null);
    setTarget('scope');
    setPluginDir('');
    setOriginalSlug(undefined);
    setSlug('');
    setName('');
    setDescription('');
    setBody('# Skill Title\n\nDescribe the step-by-step instructions here.\n');
    setDrawerOpen(true);
  };

  const openSkill = (skill: SkillEntry) => {
    if (skill.isBuiltin) {
      setReadOnlySkill(skill);
      setDrawerOpen(true);
      return;
    }
    setReadOnlySkill(null);
    setTarget(skill.target);
    setPluginDir(skill.pluginDir || '');
    setOriginalSlug(skill.slug);
    setSlug(skill.slug);
    setName(skill.name);
    setDescription(skill.description);
    setBody(skill.body);
    setDrawerOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{ slug: string }>('forge_save_skill', {
        ...scopeArgs,
        target,
        pluginDir: target === 'plugin' ? pluginDir : undefined,
        slug,
        originalSlug,
        name: name || slug,
        description,
        body,
      });
      notify('success', `Saved skill "${res.slug}".`);
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConvertSkill = async () => {
    if (!originalSlug) return;
    setBusy(true);
    try {
      const report = await forgeBridge.callTool<ConvertReport>('forge_convert_skill', {
        ...scopeArgs,
        target,
        pluginDir: target === 'plugin' ? pluginDir : undefined,
        slug: originalSlug,
        rewriteAgentRefs: drawerRewriteRefs,
        dryRun: false,
      });
      notify('success', `${originalSlug}: ${report.summary}`);
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleImportGit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{ slug: string; convertReport?: ConvertReport }>(
        'forge_import_skill_git',
        {
          ...scopeArgs,
          url: gitUrl,
          branch: gitBranch || undefined,
          subpath: gitSubpath || undefined,
          slug: gitSlug || undefined,
          target: gitTarget,
          pluginDir: gitTarget === 'plugin' ? gitPluginDir : undefined,
          overwrite: gitOverwrite,
          convertForAntigravity: gitConvert,
          rewriteAgentRefs: gitConvert ? gitRewriteRefs : false,
        }
      );
      notify(
        'success',
        res.convertReport
          ? `Imported skill "${res.slug}" (${res.convertReport.summary})`
          : `Imported skill "${res.slug}" from Git.`
      );
      setShowGitModal(false);
      setGitUrl('');
      setGitBranch('');
      setGitSubpath('');
      setGitSlug('');
      setGitConvert(true);
      setGitRewriteRefs(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleImportLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await forgeBridge.callTool<{ slug: string; convertReport?: ConvertReport }>(
        'forge_import_skill_local',
        {
          ...scopeArgs,
          sourcePath: localPath,
          slug: localSlug || undefined,
          target: localTarget,
          pluginDir: localTarget === 'plugin' ? localPluginDir : undefined,
          overwrite: localOverwrite,
          convertForAntigravity: localConvert,
          rewriteAgentRefs: localConvert ? localRewriteRefs : false,
        }
      );
      notify(
        'success',
        res.convertReport
          ? `Imported local skill "${res.slug}" (${res.convertReport.summary})`
          : `Imported local skill "${res.slug}".`
      );
      setShowLocalModal(false);
      setLocalPath('');
      setLocalSlug('');
      setLocalConvert(true);
      setLocalRewriteRefs(false);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (skill: SkillEntry) => {
    try {
      await forgeBridge.callTool('forge_delete_skill', {
        ...scopeArgs,
        target: skill.target,
        pluginDir: skill.pluginDir,
        slug: skill.slug,
      });
      notify('success', `Deleted skill "${skill.slug}".`);
      await onRefresh();
    } catch (err) {
      notify('error', (err as Error).message);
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
              {f === 'user' ? 'Your Skills' : f === 'all' ? 'All' : 'Built-in'}
            </button>
          ))}
        </div>

        <div className="toolbar-actions">
          <button className="btn btn-primary" onClick={openNewSkill}>
            <PlusIcon />
            New Skill
          </button>
          <button
            className="btn"
            disabled={!state.git.available}
            onClick={() => setShowGitModal(true)}
          >
            <GitIcon />
            Import from Git
          </button>
          <button className="btn" onClick={() => setShowLocalModal(true)}>
            <FolderIcon />
            Import Local
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="No skills in this view"
          description="Create a SKILL.md directly or import an existing skill folder from Git or local disk."
          action={
            <button className="btn btn-primary" onClick={openNewSkill}>
              <PlusIcon />
              New Skill
            </button>
          }
        />
      ) : (
        <div className="card-grid">
          {filtered.map((sk) => (
            <div
              className="card"
              key={`${sk.isBuiltin ? 'b' : 'u'}-${sk.target}-${sk.pluginDir || 'scope'}-${sk.slug}`}
            >
              <div className="card-header">
                <div className="card-title-group">
                  <div className="card-title">
                    <span>{sk.name}</span>
                    {sk.isBuiltin && <span className="badge">Built-in</span>}
                  </div>
                  <div className="card-sub">
                    {sk.target === 'scope'
                      ? `skills/${sk.slug}/SKILL.md`
                      : `plugins/${sk.pluginDir}/skills/${sk.slug}`}
                  </div>
                </div>
              </div>

              <div className="card-desc">{sk.description || 'No description in frontmatter.'}</div>

              {sk.extraFiles.length > 0 && (
                <div className="card-meta">
                  {sk.extraFiles.slice(0, 4).map((f) => (
                    <span className="badge" key={f}>
                      {f}
                    </span>
                  ))}
                  {sk.extraFiles.length > 4 && (
                    <span className="badge">+{sk.extraFiles.length - 4} more</span>
                  )}
                </div>
              )}

              <div className="card-footer">
                <button className="btn btn-sm" onClick={() => openSkill(sk)}>
                  <EditIcon />
                  {sk.isBuiltin ? 'View' : 'Edit'}
                </button>
                {!sk.isBuiltin && (
                  <ConfirmDeleteButton onConfirm={() => handleDelete(sk)} />
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {drawerOpen && (
        <Drawer
          title={
            readOnlySkill
              ? `Skill: ${readOnlySkill.name} (Read-only)`
              : originalSlug
                ? `Edit Skill: ${originalSlug}`
                : 'New Skill'
          }
          onClose={() => setDrawerOpen(false)}
          footer={
            readOnlySkill ? (
              <button className="btn" onClick={() => setDrawerOpen(false)}>
                Close
              </button>
            ) : (
              <>
                {originalSlug && (
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConvertSkill()}
                    title="Normalize SKILL.md frontmatter and Antigravity formatting on disk"
                  >
                    <ConvertIcon />
                    Convert for Antigravity
                  </button>
                )}
                <button className="btn" onClick={() => setDrawerOpen(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" form="skill-form" type="submit" disabled={busy}>
                  {busy ? 'Saving...' : 'Save SKILL.md'}
                </button>
              </>
            )
          }
        >
          {readOnlySkill ? (
            <div className="code-block">{readOnlySkill.rawContent}</div>
          ) : (
            <form id="skill-form" className="form-grid" onSubmit={handleSave}>
              <div className="field">
                <label>Destination</label>
                <TargetSelector
                  target={target}
                  pluginDir={pluginDir}
                  userPlugins={userPlugins}
                  scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} skills/`}
                  disabled={Boolean(originalSlug)}
                  onChange={(t, dir) => {
                    setTarget(t);
                    setPluginDir(dir);
                  }}
                />
              </div>

              <div className="form-row">
                <div className="field">
                  <label>Folder Slug</label>
                  <input
                    className="input"
                    required
                    placeholder="my-workflow-skill"
                    value={slug}
                    onChange={(e) => {
                      setSlug(e.target.value);
                      if (!originalSlug && !name) {
                        setName(e.target.value);
                      }
                    }}
                  />
                </div>
                <div className="field">
                  <label>Frontmatter `name`</label>
                  <input
                    className="input"
                    required
                    placeholder="my-workflow-skill"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label>Frontmatter `description` (required — guides agent activation)</label>
                <textarea
                  className="textarea"
                  required
                  rows={2}
                  placeholder="Use this skill when the user asks to..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="field">
                <label>Markdown Instructions (`SKILL.md` body)</label>
                <textarea
                  className="textarea textarea-mono"
                  rows={14}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </div>

              {originalSlug && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={drawerRewriteRefs}
                    onChange={(e) => setDrawerRewriteRefs(e.target.checked)}
                  />
                  When converting, also rewrite foreign-agent paths &amp; tool names (e.g. ~/.claude, Bash)
                </label>
              )}
            </form>
          )}
        </Drawer>
      )}

      {showGitModal && (
        <Modal
          title="Import Skill from Git URL"
          onClose={() => setShowGitModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowGitModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="git-skill-form" type="submit" disabled={busy}>
                {busy ? 'Importing...' : 'Import Skill'}
              </button>
            </>
          }
        >
          <form id="git-skill-form" className="form-grid" onSubmit={handleImportGit}>
            <div className="field">
              <label>Destination</label>
              <TargetSelector
                target={gitTarget}
                pluginDir={gitPluginDir}
                userPlugins={userPlugins}
                scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} skills/`}
                onChange={(t, dir) => {
                  setGitTarget(t);
                  setGitPluginDir(dir);
                }}
              />
            </div>
            <div className="field">
              <label>Git Repository or Subfolder URL</label>
              <input
                className="input"
                required
                placeholder="https://github.com/org/skills/tree/main/my-skill"
                value={gitUrl}
                onChange={(e) => setGitUrl(e.target.value)}
              />
            </div>
            <div className="form-row">
              <div className="field">
                <label>Branch (optional)</label>
                <input
                  className="input"
                  value={gitBranch}
                  onChange={(e) => setGitBranch(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Subpath (optional)</label>
                <input
                  className="input"
                  placeholder="skills/my-skill"
                  value={gitSubpath}
                  onChange={(e) => setGitSubpath(e.target.value)}
                />
              </div>
            </div>
            <div className="field">
              <label>Target Skill Slug (optional)</label>
              <input
                className="input"
                placeholder="Auto-derived from repo/subpath"
                value={gitSlug}
                onChange={(e) => setGitSlug(e.target.value)}
              />
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={gitConvert}
                onChange={(e) => setGitConvert(e.target.checked)}
              />
              Convert for Antigravity on import (normalize frontmatter &amp; description)
            </label>
            {gitConvert && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={gitRewriteRefs}
                  onChange={(e) => setGitRewriteRefs(e.target.checked)}
                />
                Also rewrite foreign-agent paths &amp; tool names inside markdown
              </label>
            )}
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={gitOverwrite}
                onChange={(e) => setGitOverwrite(e.target.checked)}
              />
              Overwrite if skill folder exists
            </label>
          </form>
        </Modal>
      )}

      {showLocalModal && (
        <Modal
          title="Import Skill from Local Disk"
          onClose={() => setShowLocalModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setShowLocalModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" form="local-skill-form" type="submit" disabled={busy}>
                {busy ? 'Importing...' : 'Copy Skill'}
              </button>
            </>
          }
        >
          <form id="local-skill-form" className="form-grid" onSubmit={handleImportLocal}>
            <div className="field">
              <label>Destination</label>
              <TargetSelector
                target={localTarget}
                pluginDir={localPluginDir}
                userPlugins={userPlugins}
                scopeLabel={`${state.scope === 'global' ? 'Global' : 'Workspace'} skills/`}
                onChange={(t, dir) => {
                  setLocalTarget(t);
                  setLocalPluginDir(dir);
                }}
              />
            </div>
            <div className="field">
              <label>Local Skill Folder or SKILL.md File Path</label>
              <input
                className="input"
                required
                placeholder="C:\Users\you\skills\my-skill"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Target Skill Slug (optional)</label>
              <input
                className="input"
                placeholder="Defaults to folder name"
                value={localSlug}
                onChange={(e) => setLocalSlug(e.target.value)}
              />
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={localConvert}
                onChange={(e) => setLocalConvert(e.target.checked)}
              />
              Convert for Antigravity on import (normalize frontmatter &amp; description)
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
              Overwrite if skill folder exists
            </label>
          </form>
        </Modal>
      )}
    </div>
  );
};
