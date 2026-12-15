import { useEffect, useMemo, useRef, useState } from 'react';
import { FileCode, FolderOpen, GitBranch, RefreshCw } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { confirm } from '@tauri-apps/plugin-dialog';
import { DiffLines, diffCounts } from './DiffView';
import { HIGHLIGHT_MAX_CHARS } from '../lib/highlight';
import type { GitAction, GitHistoryEntry, GitReview } from '../lib/types';

// Use Git's file headers, never a line inside a hunk that starts with +++.
// Keep unmatched (e.g. quoted or binary) patches available in the full diff.
function reviewPatches(git: GitReview | null) {
  const files = new Map<string, string>();
  const known = new Set(git?.files?.map(file => file.path));
  for (const patch of git?.diff.split(/(?=^diff --git )/m) ?? []) {
    const header = patch.split(/^@@ /m, 1)[0];
    const path = /^\+\+\+ b\/([^\t\n]+)/m.exec(header)?.[1]
      ?? /^--- a\/([^\t\n]+)/m.exec(header)?.[1]
      ?? /^diff --git a\/(.+) b\/\1$/m.exec(header)?.[1];
    if (path && known.has(path)) files.set(path, (files.get(path) ?? '') + patch);
  }
  return new Map([...files].map(([path, diff]) => [path, { diff, ...diffCounts(diff) }]));
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return <span className="review-counts"><span>+{added.toLocaleString()}</span> <span>−{removed.toLocaleString()}</span></span>;
}

export function ReviewPanel({ root, revision, busy, onChoose, onOpenFile }: {
  root: string; revision: string; busy: boolean; onChoose: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [git, setGit] = useState<Awaited<ReturnType<typeof api.workspaceGit>> | null>(null);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string>();
  const patches = useMemo(() => reviewPatches(git), [git]);
  const totals = useMemo(() => diffCounts(git?.diff ?? ''), [git?.diff]);
  const files = git?.files?.filter(file => file.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const large = (git?.diff.length ?? 0) > HIGHLIGHT_MAX_CHARS;
  const current = selected !== undefined && (!selected || patches.has(selected))
    ? selected : large ? patches.keys().next().value ?? '' : '';
  useEffect(() => { setSelected(undefined); setFilter(''); }, [root]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [commitMessage, setCommitMessage] = useState('');
  const [branchName, setBranchName] = useState('');
  const [history, setHistory] = useState<GitHistoryEntry[] | null>(null);
  const [notice, setNotice] = useState('');
  const rootRef = useRef(root);
  rootRef.current = root;
  useEffect(() => {
    if (!root || !nativeAvailable) return;
    let disposed = false;
    setLoading(true); setError(''); setGit(null); setHistory(null); setNotice('');
    api.workspaceGit(undefined, root).then(value => { if (!disposed) setGit(value); })
      .catch(e => { if (!disposed) setError(errorMessage(e)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [root, revision, refresh]);
  useEffect(() => {
    const update = () => setRefresh(n => n + 1);
    window.addEventListener('focus', update);
    return () => window.removeEventListener('focus', update);
  }, []);

  async function switchBranch(branch: string) {
    const issuedRoot = root;
    setLoading(true); setError('');
    try { const result = await api.workspaceGit(branch, issuedRoot); if (rootRef.current === issuedRoot) setGit(result); }
    catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
    finally { if (rootRef.current === issuedRoot) setLoading(false); }
  }
  async function gitAction(request: GitAction) {
    const issuedRoot = root;
    setLoading(true); setError(''); setNotice('');
    try {
      if (request.action === 'history') {
        const result = await api.workspaceGitAction<{ entries: GitHistoryEntry[] }>(issuedRoot, request);
        if (rootRef.current === issuedRoot) setHistory(result.entries);
      } else {
        const result = await api.workspaceGitAction(issuedRoot, request);
        if (rootRef.current === issuedRoot) {
          setGit(result);
          if (request.action === 'commit') { setCommitMessage(''); setNotice('Commit created.'); setHistory(null); }
          if (request.action === 'createBranch') { setBranchName(''); setNotice(`Branch ${request.name} created. Choose it above to switch.`); }
        }
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
    finally { if (rootRef.current === issuedRoot) setLoading(false); }
  }
  async function commit() {
    if (!git?.stagedTree || !commitMessage.trim()) return;
    const issuedRoot = root;
    try {
      const approved = await confirm(`Create a commit in ${root} with the currently staged changes?\n\n${commitMessage}`, { title: 'Confirm commit', kind: 'warning' });
      if (approved && rootRef.current === issuedRoot) await gitAction({ action: 'commit', message: commitMessage, expectedTree: git.stagedTree, confirmed: true });
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
  }
  return <div className="review-view">
    <div className="review-toolbar">
      <button className="file-open" title={root} disabled={busy || !nativeAvailable} onClick={onChoose}><FolderOpen size={15} />{root.split(/[\\/]/).filter(Boolean).pop() || 'Choose workspace'}</button>
      <span className="review-heading">Changes</span>
      <button className="icon-button" aria-label="Refresh changes" disabled={!root || loading || !nativeAvailable} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={15} /></button>
    </div>
    {!nativeAvailable ? <p className="panel-empty">Open the desktop application to review local Git changes.</p> : !root ? <p className="panel-empty">Choose a workspace to review its changes.</p> : null}
    {loading && <p role="status">Loading changes…</p>}
    {error && <p className="editor-error" role="alert">{error}<button onClick={() => setRefresh(n => n + 1)}>Retry</button></p>}
    {notice && <p role="status">{notice}</p>}
    {git?.repository === false && <div className="file-open-empty"><GitBranch size={28} /><h2>No Git repository</h2><p>This folder can still be edited. Select a Git repository to review changes.</p></div>}
    {git && git.repository !== false && <>
      <label className="panel-toolbar"><GitBranch size={15} />Branch<select aria-label="Switch branch" value={git.branch} disabled={busy || loading} onChange={e => void switchBranch(e.target.value)}>{!git.branch && <option value="">{git.branches.length ? 'Detached HEAD' : 'No commits yet'}</option>}{git.branches.map(branch => <option key={branch}>{branch}</option>)}</select></label>
      <div className="review-grid">
        <aside className="review-index" aria-label="Changed files">
          {!!git.files?.length && <input type="search" aria-label="Filter files" placeholder="Filter files…" value={filter} onChange={event => setFilter(event.target.value)} />}
          <div className="review-files">
            {!!git.files?.length && <button className="review-all" aria-pressed={!current} onClick={() => setSelected('')}>
              Changed files ({git.files.length}) {git.diff && <Counts {...totals} />}
            </button>}
            {files?.map(file => {
              const patch = patches.get(file.path);
              const open = () => onOpenFile(file.path);
              const deleted = file.status.trim() === 'D';
              return <div className="review-file-row" key={file.path} data-current={current === file.path}>
                <button onClick={patch ? () => setSelected(file.path) : open} disabled={!patch && deleted}
                  aria-pressed={patch ? current === file.path : undefined}
                  title={patch ? `Review ${file.path}` : `Open ${file.path} in Editor`}>
                  <span className="review-file-status" title="Index / working tree status">{file.status}</span>
                  <span className="review-path">{file.previousPath ? `${file.previousPath} → ` : ''}{file.path}</span>
                  {patch && <Counts {...patch} />}
                </button>
                {patch && !deleted && <button title={`Open ${file.path} in Editor`} aria-label={`Open ${file.path} in Editor`} onClick={open}><FileCode size={14} /></button>}
                {file.status !== '??' && file.status[0] !== ' ' && <button className="secondary" aria-label={`Unstage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'unstage', paths: [file.path, ...(file.previousPath ? [file.previousPath] : [])] })}>Unstage</button>}
                {(file.status === '??' || file.status[1] !== ' ') && <button className="secondary" aria-label={`Stage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'stage', paths: [file.path] })}>Stage</button>}
              </div>;
            })}
            {!git.files?.length && <pre>{git.status || 'Working tree clean'}</pre>}
            {!!git.files?.length && !files?.length && <p role="status">No files match this filter.</p>}
          </div>
        </aside>
        <section className="review-source" aria-label="Review changes">
          {large && current && <p className="tree-loading">Large diff. Showing {current}. Select Changed files to see all available changes.</p>}
          {git.truncated && <p className="tree-loading">Partial diff. Counts include only the lines shown. Open files in Editor for the full source.</p>}
          {git.diff ? <DiffLines key={current} diff={patches.get(current)?.diff ?? git.diff} path={current || undefined} /> : <p className="panel-empty">{git.status ? 'No tracked text diff. Open untracked files in Editor to inspect them.' : 'No changes to commit.'}</p>}
        </section>
      </div>
      <form className="review-commit" onSubmit={event => { event.preventDefault(); void commit(); }}><label>Commit message<textarea rows={2} maxLength={10000} value={commitMessage} onChange={event => setCommitMessage(event.target.value)} /></label><button className="primary" disabled={busy || loading || !git.stagedTree || !commitMessage.trim() || !git.files?.some(file => file.status !== '??' && file.status[0] !== ' ')}>Review and commit</button><small>Commits include all staged files in the repository. Unstaged edits remain on disk.</small></form>
      <details className="review-history"><summary>Branches & history</summary><form onSubmit={event => { event.preventDefault(); void gitAction({ action: 'createBranch', name: branchName }); }}><label>New branch<input value={branchName} maxLength={240} onChange={event => setBranchName(event.target.value)} /></label><button className="secondary" disabled={busy || loading || !branchName.trim()}>Create branch</button></form><button className="secondary" disabled={loading || busy} onClick={() => void gitAction({ action: 'history' })}>Load recent commits</button>{history && (history.length ? <ol>{history.map(entry => <li key={entry.id}><code>{entry.shortId}</code> {entry.subject}<small>{entry.author} · {entry.date}</small></li>)}</ol> : <p>No commits yet.</p>)}</details>
    </>}
  </div>;
}
