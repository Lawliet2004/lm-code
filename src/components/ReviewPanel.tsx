import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  FileCode,
  FolderOpen,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { confirm } from '@tauri-apps/plugin-dialog';
import { diffPath } from '../lib/diffPath';
import type { AttachContext } from '../lib/quotes';
import { splitDiffByFile } from '../lib/splitDiff';
import { BranchCompare, PatchFiles } from './BranchCompare';
import { DiffLines, diffCounts } from './DiffView';
import { HIGHLIGHT_MAX_CHARS } from '../lib/highlight';
import { readGitPreferences } from '../lib/gitPreferences';
import { useGitSync } from '../lib/gitSync';
import { formatRelativeTime } from '../lib/relativeTime';
import { DraftText } from './DraftText';
import { Select } from './ui/Select';
import './SourceControl.css';
import type { GitAction, GitCommitDiff, GitHistoryEntry, GitReview } from '../lib/types';

// Use Git's file headers, never a line inside a hunk that starts with +++.
// Keep unmatched (e.g. quoted or binary) patches available in the full diff.
function reviewPatches(git: GitReview | null) {
  const files = new Map<string, string>();
  const known = new Set(git?.files?.map(file => file.path));
  for (const patch of git?.diff.split(/(?=^diff --git )/m) ?? []) {
    const header = patch.split(/^@@ /m, 1)[0];
    const path = diffPath(/^\+\+\+ .+$/m.exec(header)?.[0] ?? '')
      ?? diffPath(/^--- .+$/m.exec(header)?.[0] ?? '')
      ?? /^diff --git a\/(.+) b\/\1$/m.exec(header)?.[1];
    if (path && known.has(path)) files.set(path, (files.get(path) ?? '') + patch);
  }
  return new Map([...files].map(([path, diff]) => [path, { diff, ...diffCounts(diff) }]));
}

type ChangedFile = NonNullable<GitReview['files']>[number];
type Group = 'conflicts' | 'staged' | 'changes';
const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const GROUPS: { id: Group; title: string }[] = [
  { id: 'conflicts', title: 'Conflicts' },
  { id: 'staged', title: 'Staged' },
  { id: 'changes', title: 'Changes' },
];
/** A file with staged and later edits belongs to both lists. */
function inGroup(file: ChangedFile, group: Group) {
  if (CONFLICTS.has(file.status)) return group === 'conflicts';
  if (group === 'staged') return file.status !== '??' && file.status[0] !== ' ';
  return group === 'changes' && (file.status === '??' || file.status[1] !== ' ');
}
const STATUS: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Untracked', '!': 'Conflict' };
function statusLetter(file: ChangedFile, group: Group) {
  if (group === 'conflicts') return '!';
  if (file.status === '??') return 'U';
  return file.status[group === 'staged' ? 0 : 1] || 'M';
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return <span className="review-counts"><span>+{added.toLocaleString()}</span> <span>−{removed.toLocaleString()}</span></span>;
}

export function ReviewPanel({ root, revision, busy, onChoose, onOpenFile, onAttachContext }: {
  onAttachContext?: AttachContext;
  root: string; revision: string; busy: boolean; onChoose: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [git, setGit] = useState<Awaited<ReturnType<typeof api.workspaceGit>> | null>(null);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string>();
  const [selectedCommit, setSelectedCommit] = useState<GitCommitDiff | null>(null);
  const patches = useMemo(() => reviewPatches(git), [git]);
  const totals = useMemo(() => diffCounts(git?.diff ?? ''), [git?.diff]);
  const allFiles = useMemo(() => splitDiffByFile(git?.diff ?? ''), [git?.diff]);
  const commitFiles = useMemo(() => splitDiffByFile(selectedCommit?.diff ?? ''), [selectedCommit?.diff]);
  const files = git?.files?.filter(file => file.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const large = (git?.diff.length ?? 0) > HIGHLIGHT_MAX_CHARS;
  const current = selected !== undefined && (!selected || patches.has(selected))
    ? selected : large ? patches.keys().next().value ?? '' : '';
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
  const [commitMessage, setCommitMessage] = useState('');
  const [amendCommit, setAmendCommit] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [stashMessage, setStashMessage] = useState('');
  const [history, setHistory] = useState<GitHistoryEntry[] | null>(null);
  const [view, setView] = useState<'changes' | 'history' | 'compare' | 'branches' | 'stashes'>('changes');
  const [notice, setNotice] = useState('');
  const rootRef = useRef(root);
  rootRef.current = root;

  // Counts requests, so a slow background read never replaces a newer result.
  const latest = useRef(0);
  const loadedRoot = useRef('');
  const load = useCallback(async (quiet: boolean) => {
    if (!root || !nativeAvailable) return;
    const id = ++latest.current;
    if (!quiet) { setLoading(true); setError(''); }
    try {
      const value = await api.workspaceGit(undefined, root);
      if (id !== latest.current) return;
      loadedRoot.current = root;
      setGit(value);
      setError('');
    } catch (e) {
      if (id === latest.current) setError(errorMessage(e));
    } finally {
      // The newest request always ends the loading state, quiet or not.
      if (id === latest.current) setLoading(false);
    }
  }, [root]);
  useEffect(() => {
    void load(loadedRoot.current === root);
    return () => { latest.current++; };
  }, [load, root, revision]);

  const loadHistory = useCallback(async () => {
    try {
      const result = await api.workspaceGitAction<{ entries: GitHistoryEntry[] }>(root, { action: 'history' });
      if (rootRef.current === root) setHistory(result.entries ?? []);
    } catch (e) { if (rootRef.current === root) setError(errorMessage(e)); }
  }, [root]);
  useEffect(() => { if (view === 'history' && root && nativeAvailable) void loadHistory(); }, [view, root, loadHistory]);

  // Edits by an agent, a terminal or another editor show up without a refresh.
  const acting = useRef(false);
  const missed = useRef(false);
  useGitSync(root, () => {
    if (acting.current) { missed.current = true; return; }
    void load(true);
    if (view === 'history') void loadHistory();
  });

  /** Read again only if the repository moved while an action was running. */
  function endAction() {
    acting.current = false;
    if (missed.current) { missed.current = false; void load(true); }
  }

  async function switchBranch(branch: string) {
    const issuedRoot = root;
    latest.current++; acting.current = true;
    setLoading(true); setError(''); setNotice('');
    try { const result = await api.workspaceGit(branch, issuedRoot); if (rootRef.current === issuedRoot) { setGit(result); setSelectedCommit(null); notifyGitBranchChanged(); } }
    catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); }
    finally { if (rootRef.current === issuedRoot) setLoading(false); endAction(); }
  }

  /** Returns whether the action succeeded for the workspace still on screen. */
  async function gitAction(request: GitAction): Promise<boolean> {
    const issuedRoot = root;
    latest.current++; acting.current = true;
    setLoading(true); setError(''); setNotice('');
    try {
      if (request.action === 'commitDiff') {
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
            void loadHistory();
            setSelectedCommit(null);
          }
          if (request.action === 'createBranch') { setBranchName(''); setNotice(`Branch ${request.name} created. Select it to switch.`); }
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
      return rootRef.current === issuedRoot;
    } catch (e) { if (rootRef.current === issuedRoot) setError(errorMessage(e)); return false; }
    finally { if (rootRef.current === issuedRoot) setLoading(false); endAction(); }
  }

  const push = () => gitAction({ action: 'push', remote: !git?.upstream ? git?.remotes?.[0]?.name : undefined, branch: !git?.upstream && git?.branch ? git.branch : undefined, setUpstream: !git?.upstream });

  async function commit(thenPush = false) {
    if (!git?.stagedTree || !commitMessage.trim()) return;
    const issuedRoot = root;
    // The staged tree on screen now. Git refuses if it differs by then.
    const expectedTree = git.stagedTree;
    try {
      // The staged list is right above the button. Only rewriting asks again.
      const approved = !amendCommit || await confirm(`Amend the last commit in ${root} with the currently staged changes?\n\n${commitMessage}`, { title: 'Confirm amend', kind: 'warning' });
      if (!approved || rootRef.current !== issuedRoot) return;
      const done = await gitAction({ action: amendCommit ? 'commitAmend' : 'commit', message: commitMessage, expectedTree, confirmed: true });
      if (done && thenPush && await push()) setNotice('Committed and pushed.');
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
  const hasRemotes = !!git?.remotes?.length;

  return <div className="review-view">
    <div className="review-toolbar">
      <button className="file-open" title={root} disabled={busy || !nativeAvailable} onClick={onChoose}><FolderOpen size={15} />{root.split(/[\\/]/).filter(Boolean).pop() || 'Choose workspace'}</button>
      <span className="review-heading">Changes</span>
      <button className="icon-button" aria-label="Refresh changes" disabled={!root || loading || !nativeAvailable} onClick={() => void load(false)}><RefreshCw size={15} className={loading ? 'spinning' : undefined} /></button>
    </div>
    {!nativeAvailable ? <p className="panel-empty">Open the desktop application to review local Git changes.</p> : !root ? <p className="panel-empty">Choose a workspace to review its changes.</p> : null}
    {loading && !git && <p role="status">Loading changes…</p>}
    {error && <p className="editor-error" role="alert">{error}<button onClick={() => void load(false)}>Retry</button></p>}
    {notice && <p role="status">{notice}</p>}
    {git?.repository === false && <div className="file-open-empty">
      <GitBranch size={28} />
      <h2>No Git repository</h2>
      <p>This folder can still be edited. Initialize Git here or select a Git repository to review changes.</p>
      <button type="button" className="primary" disabled={busy || loading} onClick={() => void gitAction({ action: 'init' })}>Initialize Git repository</button>
    </div>}
    {git && git.repository !== false && <>
      <div className="sc-bar">
        <Select label="Switch branch" className="sc-branch" align="start" value={git.branch} disabled={busy || loading} searchable={git.branches.length > 8} onChange={name => void switchBranch(name)}
          placeholder={git.branches.length ? 'Detached HEAD' : 'No commits yet'} options={git.branches.map(name => ({ value: name, label: name, icon: <GitBranch size={13} /> }))} />
        {hasRemotes && <div className="sc-remote" title={git.upstream ? `Tracking ${git.upstream}` : 'Not published yet'}>
          <button type="button" className="icon-button" aria-label="Fetch" title="Fetch" disabled={busy || loading} onClick={() => void gitAction({ action: 'fetch' })}><RefreshCw size={14} /></button>
          <button type="button" className="sc-sync" data-pending={!!git.behind} title="Pull (fast-forward only)" disabled={busy || loading || !git.upstream} onClick={() => void gitAction({ action: 'pull' })}><ArrowDownToLine size={13} /> Pull{!!git.behind && <b>{git.behind}</b>}</button>
          <button type="button" className="sc-sync" data-pending={!!git.ahead || !git.upstream} disabled={busy || loading || !git.branch} onClick={() => void push()}><ArrowUpFromLine size={13} /> {git.upstream ? 'Push' : 'Publish'}{!!git.ahead && <b>{git.ahead}</b>}</button>
        </div>}
      </div>
      <div className="sc-tabs" role="tablist" aria-label="Source control">
        {([['changes', 'Changes', git.files?.length], ['history', 'History', 0], ['compare', 'Compare', 0], ['branches', 'Branches', git.branches.length], ['stashes', 'Stashes', git.stashes?.length]] as const).map(([id, name, count]) =>
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => { setView(id); setSelectedCommit(null); }}>{name}{!!count && <small>{count}</small>}</button>)}
      </div>

      {view === 'changes' && <form className="review-commit sc-commit" onSubmit={event => { event.preventDefault(); void commit(); }}>
        <textarea aria-label="Commit message" placeholder={`Message for ${git.branch || 'this commit'}`} rows={2} maxLength={10000} value={commitMessage} onChange={event => setCommitMessage(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        <div className="sc-commit-actions">
          <DraftText kind="commit" root={root} hint={commitMessage} disabled={busy || loading || !hasStaged} onError={setError}
            onDraft={({ title, body }) => setCommitMessage(body ? `${title}\n\n${body}` : title)} />
          <label><input type="checkbox" checked={amendCommit} onChange={e => setAmendCommit(e.target.checked)} /> Amend last commit</label>
          {hasRemotes && !amendCommit && <button type="button" className="secondary" disabled={busy || loading || !git.stagedTree || !commitMessage.trim() || !hasStaged || !git.branch} onClick={() => void commit(true)}>Commit &amp; push</button>}
          <button className="primary" title="Ctrl+Enter" disabled={busy || loading || !git.stagedTree || !commitMessage.trim() || (!amendCommit && !hasStaged)}><Check size={14} aria-hidden="true" /> {amendCommit ? 'Review and amend' : 'Commit'}</button>
        </div>
        {!!git.files?.length && !hasStaged && <small>Stage the files you want to commit.</small>}
      </form>}

      {(view === 'changes' || view === 'history') && <div className="review-grid">
        {view === 'changes' ? <aside className="review-index" aria-label="Changed files">
          {!!git.files?.length && <input type="search" aria-label="Filter files" placeholder="Filter files…" value={filter} onChange={event => setFilter(event.target.value)} />}
          <div className="review-files">
            {!!git.files?.length && <button className="review-all" aria-pressed={!selectedCommit && !current} onClick={() => { setSelectedCommit(null); setSelected(''); }}>
              Changed files ({git.files.length}) {git.diff && <Counts {...totals} />}
            </button>}
            {GROUPS.map(group => {
              const rows = files?.filter(file => inGroup(file, group.id)) ?? [];
              if (!rows.length) return null;
              return <section key={group.id} className="sc-group" data-group={group.id} aria-label={group.title}>
                <header><h3>{group.title}</h3><small>{rows.length}</small>
                  {group.id === 'staged' && <button type="button" className="icon-button" aria-label="Unstage all" title="Unstage all" disabled={busy || loading} onClick={() => void gitAction({ action: 'unstageAll' })}><Minus size={14} /></button>}
                  {group.id === 'changes' && <button type="button" className="icon-button" aria-label="Stage all" title="Stage all" disabled={busy || loading} onClick={() => void gitAction({ action: 'stageAll' })}><Plus size={14} /></button>}
                </header>
                {rows.map(file => {
                  const patch = patches.get(file.path);
                  const open = () => onOpenFile(file.path);
                  const letter = statusLetter(file, group.id);
                  const deleted = file.status.trim() === 'D';
                  const cut = file.path.lastIndexOf('/') + 1;
                  return <div className="review-file-row" key={file.path} data-current={!selectedCommit && current === file.path}>
                    <button onClick={patch ? () => { setSelectedCommit(null); setSelected(file.path); } : open} disabled={!patch && deleted}
                      aria-pressed={patch ? (!selectedCommit && current === file.path) : undefined}
                      title={patch ? `Review ${file.path}` : `Open ${file.path} in Editor`}>
                      <span className="review-file-status" data-status={letter} title={STATUS[letter] ?? file.status}>{letter}</span>
                      <span className="review-path"><span>{file.path.slice(cut)}</span>{(cut > 0 || file.previousPath) && <small>{file.previousPath ? `from ${file.previousPath}` : file.path.slice(0, cut - 1)}</small>}</span>
                      {patch && <Counts {...patch} />}
                    </button>
                    <span className="sc-row-actions">
                      {patch && !deleted && <button type="button" title="Open in Editor" aria-label={`Open ${file.path} in Editor`} onClick={open}><FileCode size={14} /></button>}
                      {group.id === 'changes' && file.status !== '??' && <button type="button" title="Discard changes" aria-label={`Discard ${file.path}`} disabled={busy || loading} onClick={() => void discardFile(file.path)}><RotateCcw size={13} /></button>}
                      {group.id === 'staged'
                        ? <button type="button" title="Unstage" aria-label={`Unstage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'unstage', paths: [file.path, ...(file.previousPath ? [file.previousPath] : [])] })}><Minus size={14} /></button>
                        : <button type="button" title={group.id === 'conflicts' ? 'Mark as resolved' : 'Stage'} aria-label={`Stage ${file.path}`} disabled={busy || loading} onClick={() => void gitAction({ action: 'stage', paths: [file.path] })}><Plus size={14} /></button>}
                    </span>
                  </div>;
                })}
              </section>;
            })}
            {!git.files?.length && (git.status ? <pre>{git.status}</pre> : <p className="sc-clean"><Check size={16} aria-hidden="true" /> <span>Working tree clean</span></p>)}
            {!!git.files?.length && !files?.length && <p role="status">No files match this filter.</p>}
          </div>
        </aside> : <aside className="review-index" aria-label="Commits">
          {!history ? <p role="status">Loading commits…</p> : !history.length ? <p className="panel-empty">No commits yet.</p>
            : <ol className="sc-history">{history.map((entry, index) => <li key={entry.id}>
              <button type="button" aria-pressed={selectedCommit?.id === entry.id} onClick={() => void gitAction({ action: 'commitDiff', id: entry.id })}>
                <span className="sc-dot" data-unpushed={!!git.upstream && index < (git.ahead ?? 0)} title={!!git.upstream && index < (git.ahead ?? 0) ? 'Not pushed yet' : undefined} />
                <span className="sc-subject">{entry.subject}</span>
                <small><code>{entry.shortId}</code> {entry.author} · {formatRelativeTime(Date.parse(entry.date))}</small>
              </button>
            </li>)}</ol>}
        </aside>}
        <section className="review-source" aria-label="Review changes">
          {selectedCommit ? <>
            <p className="sc-commit-title"><strong>{selectedCommit.subject}</strong><small><code>{selectedCommit.shortId}</code> {selectedCommit.author}</small></p>
            {selectedCommit.truncated && <p className="tree-loading">Partial diff. This commit is too large to show in full.</p>}
            <PatchFiles key={selectedCommit.id} onAttachContext={onAttachContext} commit={selectedCommit.shortId} files={commitFiles} />
            {!commitFiles.length && <DiffLines onAttachContext={onAttachContext} commit={selectedCommit.shortId} diff={selectedCommit.diff} />}
          </> : view === 'history' ? <p className="panel-empty">Select a commit to see what it changed.</p> : <>
            {large && current && <p className="tree-loading">Large diff. Showing {current}. Select Changed files to see all available changes.</p>}
            {git.incomplete && <p role="status">Large repository. File list or automatic change detection may be incomplete.</p>}
            {git.truncated && <p className="tree-loading">Partial diff. Counts include only the lines shown. Open files in Editor for the full source.</p>}
            {git.diff && !current && allFiles.length ? <PatchFiles onAttachContext={onAttachContext} files={allFiles} />
              : git.diff ? <DiffLines key={current} onAttachContext={onAttachContext} diff={patches.get(current)?.diff ?? git.diff} path={current || undefined} /> : <p className="panel-empty">{git.status || git.files?.length ? 'No tracked text diff. Open untracked files in Editor to inspect them.' : 'No changes to commit.'}</p>}
          </>}
        </section>
      </div>}

      {view === 'compare' && <BranchCompare root={root} revision={git.branch + ' ' + revision} onAttachContext={onAttachContext} />}

      {view === 'branches' && <div className="sc-page">
        <form className="sc-inline" onSubmit={event => { event.preventDefault(); void gitAction({ action: 'createAndSwitchBranch', name: branchName }); }}>
          <input aria-label="New branch" placeholder="New branch name" value={branchName} maxLength={240} onChange={event => setBranchName(event.target.value)} />
          <button type="button" className="secondary" disabled={busy || loading || !branchName.trim()} onClick={() => void gitAction({ action: 'createBranch', name: branchName })}>Create</button>
          <button type="submit" className="primary" disabled={busy || loading || !branchName.trim()}>Create &amp; switch</button>
        </form>
        <ul className="sc-list">{git.branches.map(branch => <li key={branch} data-current={branch === git.branch}>
          <GitBranch size={14} aria-hidden="true" /><span>{branch}</span>
          {branch === git.branch ? <small>Current</small> : <>
            <button type="button" className="secondary" aria-label={`Switch to ${branch}`} disabled={busy || loading} onClick={() => void switchBranch(branch)}>Switch</button>
            <button type="button" className="icon-button" aria-label={`Delete branch ${branch}`} title="Delete merged branch" disabled={busy || loading} onClick={() => void deleteBranch(branch)}><Trash2 size={13} /></button>
          </>}
        </li>)}</ul>
      </div>}

      {view === 'stashes' && <div className="sc-page">
        <form className="sc-inline" onSubmit={event => { event.preventDefault(); void gitAction({ action: 'stashPush', message: stashMessage || undefined, includeUntracked: readGitPreferences().stashIncludeUntracked }); }}>
          <input aria-label="Stash changes" placeholder="Optional stash message" value={stashMessage} maxLength={240} onChange={event => setStashMessage(event.target.value)} />
          <button type="submit" className="primary" disabled={busy || loading || !git.files?.length}><Archive size={13} aria-hidden="true" /> Stash</button>
        </form>
        {!git.stashes?.length ? <p className="panel-empty">Nothing is stashed. Stash your changes to set them aside for later.</p>
          : <ul className="sc-list">{git.stashes.map(stash => <li key={stash.refName}>
            <Archive size={14} aria-hidden="true" /><span title={stash.refName}>{stash.message}</span>
            <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'stashApply', index: stash.index })}>Apply</button>
            <button type="button" className="secondary" disabled={busy || loading} onClick={() => void gitAction({ action: 'stashPop', index: stash.index })}>Pop</button>
            <button type="button" className="icon-button" aria-label={`Drop ${stash.refName}`} title="Drop" disabled={busy || loading} onClick={() => void dropStash(stash.index)}><Trash2 size={13} /></button>
          </li>)}</ul>}
      </div>}
    </>}
  </div>;
}
