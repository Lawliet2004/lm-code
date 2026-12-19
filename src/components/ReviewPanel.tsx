import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  FileCode,
  FolderOpen,
  GitBranch,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { confirm } from '@tauri-apps/plugin-dialog';
import { DiffLines, diffCounts } from './DiffView';
import { HIGHLIGHT_MAX_CHARS } from '../lib/highlight';
import { readGitPreferences } from './GitSettings';
import type { GitAction, GitCommitDiff, GitHistoryEntry, GitReview } from '../lib/types';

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
  const [selectedCommit, setSelectedCommit] = useState<GitCommitDiff | null>(null);
  const patches = useMemo(() => reviewPatches(git), [git]);
  const totals = useMemo(() => diffCounts(git?.diff ?? ''), [git?.diff]);
  const files = git?.files?.filter(file => file.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const large = (git?.diff.length ?? 0) > HIGHLIGHT_MAX_CHARS;
  const current = selected !== undefined && (!selected || patches.has(selected))
    ? selected : large ? patches.keys().next().value ?? '' : '';
  const [defaultSplit, setDefaultSplit] = useState(() => readGitPreferences().diffLayout === 'split');
  useEffect(() => {
    setSelected(undefined);
    setSelectedCommit(null);
    setFilter('');
    setGit(null);
    setHistory(null);
    setNotice('');
  }, [root]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [commitMessage, setCommitMessage] = useState('');
  const [amendCommit, setAmendCommit] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [stashMessage, setStashMessage] = useState('');
  const [history, setHistory] = useState<GitHistoryEntry[] | null>(null);
  const [notice, setNotice] = useState('');
  const rootRef = useRef(root);
  rootRef.current = root;

  useEffect(() => {
    if (!root || !nativeAvailable) return;
    let disposed = false;
    setLoading(true); setError('');
    setDefaultSplit(readGitPreferences().diffLayout === 'split');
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
    setLoading(true); setError(''); setNotice('');
    try { const result = await api.workspaceGit(branch, issuedRoot); if (rootRef.current === issuedRoot) { setGit(result); setSelectedCommit(null); notifyGitBranchChanged(); } }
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
      } else if (request.action === 'commitDiff') {
        const result = await api.workspaceGitAction<GitCommitDiff>(issuedRoot, request);
        if (rootRef.current === issuedRoot) setSelectedCommit(result);
      } else {
        const result = await api.workspaceGitAction(issuedRoot, request);
        if (rootRef.current === issuedRoot) {
          setGit(result);
          notifyGitBranchChanged();
          if (request.action === 'commit' || request.action === 'commitAmend') {
            setCommitMessage('');
            setAmendCommit(false);
            setNotice(request.action === 'commitAmend' ? 'Last commit amended.' : 'Commit created.');
            setHistory(null);
            setSelectedCommit(null);
          }
          if (request.action === 'createBranch') { setBranchName(''); setNotice(`Branch ${request.name} created. Choose it above to switch.`); }
          if (request.action === 'createAndSwitchBranch') { setBranchName(''); setNotice(`Created and switched to ${request.name}.`); }
          if (request.action === 'deleteBranch') { setNotice(`Deleted branch ${request.name}.`); }
          if (request.action === 'stashPush') { setStashMessage(''); setNotice('Changes stashed.'); }
          if (request.action === 'stashApply') { setNotice('Stash applied.'); }
          if (request.action === 'stashPop') { setNotice('Stash popped.'); }
          if (request.action === 'stashDrop') { setNotice('Stash dropped.'); }
          if (request.action === 'fetch') { setNotice('Fetched remote updates.'); }
          if (request.action === 'pull') { setNotice('Pulled fast-forward updates.'); }
          if (request.action === 'push') { setNotice('Pushed commits to remote.'); }
          if (request.action === 'discard') { setNotice('Discarded working-tree changes.'); }
          if (request.action === 'init') { setNotice('Git repository initialized.'); }
        }
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
    finally { if (rootRef.current === issuedRoot) setLoading(false); }
  }

  async function commit() {
    if (!git?.stagedTree || !commitMessage.trim()) return;
    const issuedRoot = root;
    const action = amendCommit ? 'commitAmend' : 'commit';
    try {
      const promptText = amendCommit
        ? `Amend the last commit in ${root} with the currently staged changes?\n\n${commitMessage}`
        : `Create a commit in ${root} with the currently staged changes?\n\n${commitMessage}`;
      const approved = await confirm(promptText, { title: amendCommit ? 'Confirm amend' : 'Confirm commit', kind: 'warning' });
      if (approved && rootRef.current === issuedRoot) {
        await gitAction({ action, message: commitMessage, expectedTree: git.stagedTree, confirmed: true });
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
  }

  async function discardFile(path: string) {
    const issuedRoot = root;
    try {
      const approved = await confirm(`Discard unstaged working-tree edits to ${path}? This cannot be undone.`, { title: 'Discard changes', kind: 'warning' });
      if (approved && rootRef.current === issuedRoot) {
        await gitAction({ action: 'discard', paths: [path], confirmed: true });
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
  }

  async function deleteBranch(name: string) {
    const issuedRoot = root;
    try {
      const approved = await confirm(`Safely delete merged branch ${name}?`, { title: 'Delete branch', kind: 'warning' });
      if (approved && rootRef.current === issuedRoot) {
        await gitAction({ action: 'deleteBranch', name, confirmed: true });
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
  }

  async function dropStash(index: number) {
    const issuedRoot = root;
    try {
      const approved = await confirm(`Drop stash@{${index}} permanently?`, { title: 'Drop stash', kind: 'warning' });
      if (approved && rootRef.current === issuedRoot) {
        await gitAction({ action: 'stashDrop', index, confirmed: true });
      }
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
  }

  const hasStaged = !!git?.files?.some(file => file.status !== '??' && file.status[0] !== ' ');
  const hasUnstaged = !!git?.files?.some(file => file.status === '??' || file.status[1] !== ' ');
  const hasRemotes = !!git?.remotes?.length;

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
    {git?.repository === false && <div className="file-open-empty">
      <GitBranch size={28} />
      <h2>No Git repository</h2>
      <p>This folder can still be edited. Initialize Git here or select a Git repository to review changes.</p>
      <button type="button" className="primary" disabled={busy || loading} onClick={() => void gitAction({ action: 'init' })}>Initialize Git repository</button>
    </div>}
    {git && git.repository !== false && <>
      <div className="panel-toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <GitBranch size={15} />Branch
          <select aria-label="Switch branch" value={git.branch} disabled={busy || loading} onChange={e => void switchBranch(e.target.value)}>
            {!git.branch && <option value="">{git.branches.length ? 'Detached HEAD' : 'No commits yet'}</option>}
            {git.branches.map(branch => <option key={branch}>{branch}</option>)}
          </select>
        </label>
        {git.upstream && <small title={git.upstream}>↑{git.ahead ?? 0} ↓{git.behind ?? 0}</small>}
        {hasRemotes && <div style={{ display: 'inline-flex', gap: 4, marginLeft: 'auto' }}>
          <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'fetch' })}>Fetch</button>
          <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'pull' })}><ArrowDownToLine size={13} /> Pull</button>
          <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'push', remote: !git.upstream ? git.remotes?.[0]?.name : undefined, branch: !git.upstream && git.branch ? git.branch : undefined, setUpstream: !git.upstream })}><ArrowUpFromLine size={13} /> Push</button>
        </div>}
      </div>
      <div className="review-grid">
        <aside className="review-index" aria-label="Changed files">
          {!!git.files?.length && <input type="search" aria-label="Filter files" placeholder="Filter files…" value={filter} onChange={event => setFilter(event.target.value)} />}
          {!!git.files?.length && <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            {hasUnstaged && <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'stageAll' })}>Stage all</button>}
            {hasStaged && <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'unstageAll' })}>Unstage all</button>}
          </div>}
          <div className="review-files">
            {!!git.files?.length && <button className="review-all" aria-pressed={!selectedCommit && !current} onClick={() => { setSelectedCommit(null); setSelected(''); }}>
              Changed files ({git.files.length}) {git.diff && <Counts {...totals} />}
            </button>}
            {files?.map(file => {
              const patch = patches.get(file.path);
              const open = () => onOpenFile(file.path);
              const deleted = file.status.trim() === 'D';
              const trackedUnstaged = file.status !== '??' && file.status[1] !== ' ';
              return <div className="review-file-row" key={file.path} data-current={!selectedCommit && current === file.path}>
                <button onClick={patch ? () => { setSelectedCommit(null); setSelected(file.path); } : open} disabled={!patch && deleted}
                  aria-pressed={patch ? (!selectedCommit && current === file.path) : undefined}
                  title={patch ? `Review ${file.path}` : `Open ${file.path} in Editor`}>
                  <span className="review-file-status" title="Index / working tree status">{file.status}</span>
                  <span className="review-path">{file.previousPath ? `${file.previousPath} → ` : ''}{file.path}</span>
                  {patch && <Counts {...patch} />}
                </button>
                {patch && !deleted && <button title={`Open ${file.path} in Editor`} aria-label={`Open ${file.path} in Editor`} onClick={open}><FileCode size={14} /></button>}
                {trackedUnstaged && <button type="button" className="secondary" title={`Discard unstaged changes to ${file.path}`} aria-label={`Discard ${file.path}`} disabled={busy || loading} onClick={() => void discardFile(file.path)}><RotateCcw size={13} /></button>}
                {file.status !== '??' && file.status[0] !== ' ' && <button className="secondary" aria-label={`Unstage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'unstage', paths: [file.path, ...(file.previousPath ? [file.previousPath] : [])] })}>Unstage</button>}
                {(file.status === '??' || file.status[1] !== ' ') && <button className="secondary" aria-label={`Stage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'stage', paths: [file.path] })}>Stage</button>}
              </div>;
            })}
            {!git.files?.length && <pre>{git.status || 'Working tree clean'}</pre>}
            {!!git.files?.length && !files?.length && <p role="status">No files match this filter.</p>}
          </div>
        </aside>
        <section className="review-source" aria-label="Review changes">
          {selectedCommit ? <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <span><code>{selectedCommit.shortId}</code> <strong>{selectedCommit.subject}</strong> <small>{selectedCommit.author}</small></span>
              <button type="button" className="secondary" onClick={() => setSelectedCommit(null)}>Back to working tree</button>
            </div>
            <DiffLines key={selectedCommit.id} diff={selectedCommit.diff} defaultSplit={defaultSplit} />
          </> : <>
            {large && current && <p className="tree-loading">Large diff. Showing {current}. Select Changed files to see all available changes.</p>}
            {git.truncated && <p className="tree-loading">Partial diff. Counts include only the lines shown. Open files in Editor for the full source.</p>}
            {git.diff ? <DiffLines key={current} diff={patches.get(current)?.diff ?? git.diff} path={current || undefined} defaultSplit={defaultSplit} /> : <p className="panel-empty">{git.status ? 'No tracked text diff. Open untracked files in Editor to inspect them.' : 'No changes to commit.'}</p>}
          </>}
        </section>
      </div>
      <form className="review-commit" onSubmit={event => { event.preventDefault(); void commit(); }}>
        <label>Commit message<textarea rows={2} maxLength={10000} value={commitMessage} onChange={event => setCommitMessage(event.target.value)} /></label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <input type="checkbox" checked={amendCommit} onChange={e => setAmendCommit(e.target.checked)} />
          Amend last commit
        </label>
        <button className="primary" disabled={busy || loading || !git.stagedTree || !commitMessage.trim() || (!amendCommit && !hasStaged)}>
          {amendCommit ? 'Review and amend' : 'Review and commit'}
        </button>
        <small>Commits include all staged files in the repository. Unstaged edits remain on disk.</small>
      </form>
      <details className="review-history">
        <summary>Branches, stashes &amp; history</summary>
        <form onSubmit={event => { event.preventDefault(); void gitAction({ action: 'createBranch', name: branchName }); }}>
          <label>New branch<input value={branchName} maxLength={240} onChange={event => setBranchName(event.target.value)} /></label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="submit" className="secondary" disabled={busy || loading || !branchName.trim()}>Create branch</button>
            <button type="button" className="secondary" disabled={busy || loading || !branchName.trim()} onClick={() => void gitAction({ action: 'createAndSwitchBranch', name: branchName })}>Create &amp; switch</button>
          </div>
        </form>
        {git.branches.filter(b => b !== git.branch).length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {git.branches.filter(b => b !== git.branch).map(branch => (
              <button key={branch} type="button" className="secondary" aria-label={`Delete branch ${branch}`} disabled={busy || loading} onClick={() => void deleteBranch(branch)}>
                <Trash2 size={12} /> {branch}
              </button>
            ))}
          </div>
        )}
        <form style={{ marginTop: 8 }} onSubmit={event => { event.preventDefault(); void gitAction({ action: 'stashPush', message: stashMessage || undefined, includeUntracked: readGitPreferences().stashIncludeUntracked }); }}>
          <label>Stash changes<input placeholder="Optional stash message…" value={stashMessage} maxLength={240} onChange={event => setStashMessage(event.target.value)} /></label>
          <button type="submit" className="secondary" disabled={busy || loading || !git.files?.length}><Archive size={13} /> Stash</button>
        </form>
        {!!git.stashes?.length && (
          <ul style={{ margin: '6px 0', paddingLeft: 16 }}>
            {git.stashes.map(stash => (
              <li key={stash.refName} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <code>{stash.refName}</code> <span>{stash.message}</span>
                <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'stashApply', index: stash.index })}>Apply</button>
                <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'stashPop', index: stash.index })}>Pop</button>
                <button type="button" className="secondary" aria-label={`Drop ${stash.refName}`} disabled={busy || loading} onClick={() => void dropStash(stash.index)}>Drop</button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="secondary" style={{ marginTop: 8 }} disabled={loading || busy} onClick={() => void gitAction({ action: 'history' })}>Load recent commits</button>
        {history && (history.length ? <ol>{history.map(entry => <li key={entry.id}>
          <button type="button" className="secondary" style={{ textAlign: 'left' }} onClick={() => void gitAction({ action: 'commitDiff', id: entry.id })}>
            <code>{entry.shortId}</code> {entry.subject}
          </button>{' '}
          <small>{entry.author} · {entry.date}</small>
        </li>)}</ol> : <p>No commits yet.</p>)}
      </details>
    </>}
  </div>;
}
