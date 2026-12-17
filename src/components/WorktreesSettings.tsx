import { useCallback, useEffect, useState } from 'react';
import { FolderGit2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { GitReview } from '../lib/types';

export function WorktreesSettings({ root }: { root?: string }) {
  const [git, setGit] = useState<GitReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [createBranch, setCreateBranch] = useState(true);

  const load = useCallback(async () => {
    if (!nativeAvailable || !root) return;
    setLoading(true);
    setError('');
    try {
      setGit(await api.workspaceGit(undefined, root));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    setGit(null);
    setNotice('');
    void load();
  }, [load]);

  async function addWorktree() {
    if (!root || !newPath.trim() || !newBranch.trim()) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const updated = await api.workspaceGitAction(root, {
        action: 'worktreeAdd',
        path: newPath.trim(),
        branch: newBranch.trim(),
        createBranch,
      });
      setGit(updated);
      setNewPath('');
      setNewBranch('');
      setNotice('Worktree created.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  async function removeWorktree(targetPath: string) {
    if (!root) return;
    try {
      const approved = await confirm(
        `Remove linked worktree at ${targetPath}? Uncommitted changes will prevent removal.`,
        { title: 'Remove worktree', kind: 'warning' },
      );
      if (!approved) return;
      setLoading(true);
      setError('');
      setNotice('');
      const updated = await api.workspaceGitAction(root, {
        action: 'worktreeRemove',
        path: targetPath,
        confirmed: true,
      });
      setGit(updated);
      setNotice('Worktree removed.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  async function pruneWorktrees() {
    if (!root) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      setGit(await api.workspaceGitAction(root, { action: 'worktreePrune' }));
      setNotice('Pruned stale worktree metadata.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  const worktrees = git?.worktrees ?? [];

  return (
    <div className="settings-page">
      <div className="page-heading">
        <h1>Worktrees</h1>
        <p>Run parallel branches in isolated directories without switching your main checkout.</p>
      </div>

      {!nativeAvailable ? (
        <p className="catalog-notice">Worktree management is available in the desktop application.</p>
      ) : !root ? (
        <p className="catalog-notice">Select a Git workspace folder to manage its worktrees.</p>
      ) : git?.repository === false ? (
        <p className="catalog-notice">The active workspace is not a Git repository.</p>
      ) : (
        <>
          <section className="preference-section" aria-labelledby="worktrees-list-heading">
            <div className="preference-section-heading">
              <h2 id="worktrees-list-heading">Registered worktrees</h2>
            </div>
            <div className="preference-group">
              <div className="preference-row">
                <div className="preference-copy">
                  <span className="preference-title">Repository worktrees ({worktrees.length})</span>
                  <span className="preference-desc">{root}</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="secondary" disabled={loading} onClick={() => void pruneWorktrees()}>
                    Prune stale
                  </button>
                  <button type="button" className="secondary" disabled={loading} onClick={() => void load()}>
                    <RefreshCw size={14} /> Refresh
                  </button>
                </div>
              </div>
              {worktrees.map(wt => (
                <div className="preference-row" key={wt.path}>
                  <div className="preference-copy">
                    <span className="preference-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <FolderGit2 size={14} />
                      {wt.branch || (wt.detached ? 'Detached HEAD' : 'Bare')}
                      {wt.main && <small>(main)</small>}
                    </span>
                    <span className="preference-desc">
                      {wt.path} {wt.head ? `· ${wt.head.slice(0, 7)}` : ''}
                    </span>
                  </div>
                  {!wt.main && (
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Remove worktree ${wt.path}`}
                      disabled={loading}
                      onClick={() => void removeWorktree(wt.path)}
                    >
                      <Trash2 size={14} /> Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="preference-section" aria-labelledby="worktrees-add-heading">
            <div className="preference-section-heading">
              <h2 id="worktrees-add-heading">Add worktree</h2>
            </div>
            <div className="preference-group">
              <form
                className="preference-row preference-row-block"
                onSubmit={event => {
                  event.preventDefault();
                  void addWorktree();
                }}
              >
                <div className="field-pair" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label>
                    <span className="preference-title">Target directory path</span>
                    <input
                      type="text"
                      aria-label="Worktree path"
                      placeholder="../my-repo-feature"
                      value={newPath}
                      onChange={e => setNewPath(e.target.value)}
                    />
                  </label>
                  <label>
                    <span className="preference-title">Branch name</span>
                    <input
                      type="text"
                      aria-label="Worktree branch"
                      placeholder="feature/worktree-task"
                      value={newBranch}
                      onChange={e => setNewBranch(e.target.value)}
                    />
                  </label>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={createBranch}
                    onChange={e => setCreateBranch(e.target.checked)}
                  />
                  <span>Create a new branch (-b)</span>
                </label>
                <div>
                  <button
                    type="submit"
                    className="primary"
                    disabled={loading || !newPath.trim() || !newBranch.trim()}
                  >
                    <Plus size={14} /> Add worktree
                  </button>
                </div>
              </form>
            </div>
          </section>
        </>
      )}

      {notice && (
        <p role="status" className="catalog-notice">
          {notice}
        </p>
      )}
      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
