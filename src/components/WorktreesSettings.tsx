import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderGit2, FolderOpen, Lock, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatRelativeTime } from '../lib/relativeTime';
import { useGitSync } from '../lib/gitSync';
import { DiffLines } from './DiffView';
import type { Project, GitAction, GitReview, GitWorktreeStatus } from '../lib/types';
import './GitHub.css';

/** A sibling folder named after the repository and branch: ../app-fix-login */
export function suggestedWorktreePath(repoRoot: string, branch: string): string {
  const name = repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? 'worktree';
  const slug = branch.trim().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return slug ? `../${name}-${slug}` : '';
}

export function WorktreesSettings({ projects = [], root, onOpen }: { projects?: Project[]; root?: string; onOpen?: (path: string) => Promise<unknown> }) {
  const [git, setGit] = useState<GitReview | null>(null);
  const [status, setStatus] = useState<Map<string, GitWorktreeStatus>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [base, setBase] = useState('');
  const [createBranch, setCreateBranch] = useState(true);
  const request = useRef(0);

  const inspect = useCallback(async (next: GitReview, id: number) => {
    setGit(next);
    if (next.repository === false) return;
    // Counting changes visits every checkout, so the list appears first.
    try {
      const result = await api.workspaceGitAction<{ worktrees?: GitWorktreeStatus[] }>(root!, { action: 'worktreeStatus' });
      if (id === request.current) setStatus(new Map(result?.worktrees?.map(item => [item.path, item])));
    } catch {
      if (id === request.current) setStatus(new Map());
    }
  }, [root]);

  const run = useCallback(async (task: () => Promise<GitReview>, done = '') => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const next = await task();
      if (id !== request.current) return false;
      setNotice(done);
      void inspect(next, id);
      return true;
    } catch (e) {
      if (id === request.current) setError(errorMessage(e));
      return false;
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [inspect]);

  const load = useCallback(() => {
    if (nativeAvailable && root) void run(() => api.workspaceGit(undefined, root));
  }, [root, run]);

  useEffect(() => {
    setGit(null);
    setStatus(new Map());
    load();
    return () => { request.current++; };
  }, [load]);

  const act = (action: GitAction, done: string) => run(() => api.workspaceGitAction(root!, action), done);
  const worktrees = git?.worktrees ?? [];
  const inUse = new Set(worktrees.map(wt => wt.branch));
  const available = (git?.branches ?? []).filter(name => !inUse.has(name));
  const suggested = suggestedWorktreePath(git?.repoRoot || root || '', newBranch);

  async function add() {
    const path = newPath.trim() || suggested;
    if (!path || !newBranch.trim()) return;
    const ok = await act({
      action: 'worktreeAdd', path, branch: newBranch.trim(), createBranch,
      ...(createBranch && base && { base }),
    }, `Created ${newBranch.trim()} at ${path}.`);
    if (ok) {
      setNewPath('');
      setNewBranch('');
      setBase('');
    }
  }

  async function remove(path: string) {
    // Only a count Git actually reported may offer to discard files.
    const changed = status.get(path)?.changed ?? 0;
    try {
      const approved = await confirm(
        changed
          ? `${path} has ${changed} uncommitted ${changed === 1 ? 'file' : 'files'}. Remove the worktree and permanently delete them? The branch is kept.`
          : `Remove the worktree at ${path}? The branch is kept.`,
        { title: 'Remove worktree', kind: 'warning' },
      );
      if (approved) await act({ action: 'worktreeRemove', path, confirmed: true, ...(changed && { force: true }) }, 'Worktree removed.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function open(path: string) {
    setError('');
    try {
      await onOpen?.(path);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="settings-page github-page">
      <div className="page-heading">
        <h1>Worktrees</h1>
        <p>Run parallel branches in isolated directories without switching your main checkout.</p>
      </div>
      {nativeAvailable && projects.length > 1 && <RepositoryOverview projects={projects} />}
      {error && <p className="error-banner" role="alert">{error}</p>}
      {notice && <p className="gh-notice" role="status">{notice}</p>}
      {!nativeAvailable ? (
        <p className="gh-muted">Worktree management is available in the desktop application.</p>
      ) : !root ? (
        <p className="gh-muted">Select a Git workspace folder to manage its worktrees.</p>
      ) : git?.repository === false ? (
        <p className="gh-muted">The active workspace is not a Git repository.</p>
      ) : (
        <>
          <div className="gh-toolbar">
            <strong>Repository worktrees{git && ` (${worktrees.length})`}</strong>
            <div className="gh-toolbar-end">
              {worktrees.some(wt => wt.prunable) && (
                <button type="button" className="secondary" disabled={loading}
                  onClick={() => void act({ action: 'worktreePrune' }, 'Removed records of missing worktrees.')}>Clean up missing</button>
              )}
              <button type="button" className="secondary gh-icon-button" aria-label="Refresh" title="Refresh" disabled={loading} onClick={load}>
                <RefreshCw size={15} />
              </button>
            </div>
          </div>
          {!git && loading && <p className="gh-muted" role="status">Reading worktrees…</p>}
          <ul className="gh-list">
            {worktrees.map(wt => {
              const info = status.get(wt.path);
              return (
                <li key={wt.path} className="gh-worktree">
                  <FolderGit2 size={16} aria-hidden="true" />
                  <div className="gh-row-main">
                    <span className="gh-row-title">
                      {wt.branch || (wt.detached ? 'Detached HEAD' : 'Bare')}
                      {wt.main && <span className="gh-label">Main checkout</span>}
                      {wt.locked && <span className="gh-label"><Lock size={11} aria-hidden="true" /> Locked</span>}
                      {wt.prunable && <span className="gh-label" data-tone="error">Folder missing</span>}
                      {!!info?.changed && <span className="gh-label" data-tone="warn">{info.changed} uncommitted</span>}
                      {info?.changed === 0 && <span className="gh-label">Clean</span>}
                    </span>
                    <span className="gh-row-meta"><code title={wt.path}>{wt.path}</code></span>
                    <span className="gh-row-meta">
                      {wt.head && <code>{wt.head.slice(0, 7)}</code>}
                      {info?.subject && <span>{info.subject}</span>}
                      {info?.date && <span>{formatRelativeTime(Date.parse(info.date))}</span>}
                    </span>
                  </div>
                  <div className="gh-toolbar-end">
                    {onOpen && wt.path !== root && !wt.bare && !wt.prunable && (
                      <button type="button" className="secondary" onClick={() => void open(wt.path)}><FolderOpen size={14} aria-hidden="true" /> Open</button>
                    )}
                    {!wt.main && !wt.locked && !wt.prunable && (
                      <button type="button" className="secondary gh-icon-button" aria-label={`Remove worktree ${wt.path}`} title="Remove worktree"
                        disabled={loading} onClick={() => void remove(wt.path)}><Trash2 size={14} /></button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <form className="gh-create" onSubmit={event => { event.preventDefault(); void add(); }}>
            <div className="gh-tabs" role="group" aria-label="Branch source">
              <button type="button" aria-pressed={createBranch} onClick={() => { setCreateBranch(true); setNewBranch(''); }}>New branch</button>
              <button type="button" aria-pressed={!createBranch} onClick={() => { setCreateBranch(false); setNewBranch(''); }}>Existing branch</button>
            </div>
            <div className="gh-fields">
              {createBranch ? (
                <>
                  <label>Branch name
                    <input type="text" aria-label="Worktree branch" placeholder="feature/worktree-task" value={newBranch} onChange={e => setNewBranch(e.target.value)} />
                  </label>
                  <label>Start from
                    <select aria-label="Start from" value={base} onChange={e => setBase(e.target.value)}>
                      <option value="">Current commit</option>
                      {(git?.branches ?? []).map(name => <option key={name}>{name}</option>)}
                    </select>
                  </label>
                </>
              ) : (
                <label>Branch
                  <select aria-label="Worktree branch" value={newBranch} onChange={e => setNewBranch(e.target.value)}>
                    <option value="">{available.length ? 'Choose a branch' : 'Every branch is already checked out'}</option>
                    {available.map(name => <option key={name}>{name}</option>)}
                  </select>
                </label>
              )}
              <label>Folder
                <input type="text" aria-label="Worktree path" placeholder={suggested || '../my-repo-feature'} value={newPath} onChange={e => setNewPath(e.target.value)} />
              </label>
            </div>
            <div className="gh-create-actions">
              <button type="submit" className="primary" disabled={loading || !newBranch.trim() || !(newPath.trim() || suggested)}>
                <Plus size={14} aria-hidden="true" /> Add worktree
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}

function RepositoryOverview({ projects }: { projects: Project[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  return <details className="gh-section">
    <summary>Compare project changes</summary>
    <p className="gh-muted">Select projects to inspect their current changes. Thread access stays in its original folder.</p>
    <div className="gh-toolbar">{projects.map(project => <label key={project.id} title={project.path}>
      <input type="checkbox" checked={selected.includes(project.id)}
        onChange={e => setSelected(e.target.checked ? [...selected, project.id] : selected.filter(id => id !== project.id))} />
      {project.name}
    </label>)}</div>
    {projects.filter(p => selected.includes(p.id)).map(p => <RepositoryChanges key={p.path} project={p} />)}
  </details>;
}

function RepositoryChanges({ project }: { project: Project }) {
  const [git, setGit] = useState<GitReview>();
  const [error, setError] = useState('');
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const result = await api.workspaceGit(undefined, project.path);
      if (version === request.current) { setGit(result); setError(''); }
    } catch (e) { if (version === request.current) setError(errorMessage(e)); }
  }, [project.path]);
  useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);
  useGitSync(project.path, refresh, true);
  return <details className="gh-file">
    <summary>{project.name} · {error || (!git ? 'Loading…' : git.repository === false ? 'No repository' :
      `${git.branch} · ${git.files?.length ?? 0} changed files`)}</summary>
    {git && !error && <>{git.truncated && <p>Partial diff</p>}<pre>{git.status}</pre>
      {git.diff && <DiffLines diff={git.diff} />}</>}
  </details>;
}
