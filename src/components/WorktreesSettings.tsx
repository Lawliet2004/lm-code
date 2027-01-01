import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Archive, ChevronRight, Ellipsis, FolderGit2, FolderOpen, GitBranch, Laptop, Loader, Lock, MessageSquare, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatBytes } from '../lib/formatBytes';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { formatRelativeTime } from '../lib/relativeTime';
import { shortPath } from '../lib/shortPath';
import { historyTitle } from '../lib/threadTitle';
import { isThreadSettingOverridden, resetScopedThreadSetting, resolveThreadSettings, updateScopedThreadSetting, useThreadSettings } from '../lib/threadSettings';
import type { GitReview, Project, WorktreeDetails, WorktreeEntry, WorktreeReport, WorktreeRepository, WorktreeSettings, WorktreeSettingsView } from '../lib/types';
import { ProjectScope, SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { Choice, OptionalNumber, Switch, TextField } from './ui/Fields';
import { FolderField } from './ui/FolderField';
import { menuKeys, Popover } from './ui/Popover';
import { Select } from './ui/Select';
import './WorktreesSettings.css';

/** A sibling folder named after the repository and branch: ../app-fix-login */
export function suggestedWorktreePath(repoRoot: string, branch: string): string {
  const name = repoRoot.split(/[\\/]/).filter(Boolean).pop() ?? 'worktree';
  const slug = branch.trim().replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return slug ? `../${name}-${slug}` : '';
}

const WHERE = [
  { value: 'current', label: 'Current checkout' }, { value: 'worktree', label: 'New worktree' }, { value: 'ask', label: 'Ask each time' },
] as const;
const SUBMODULES = [
  { value: 'recursive', label: 'All levels', hint: 'Submodules and their submodules' },
  { value: 'topLevel', label: 'First level', hint: 'Only the submodules of the project' },
  { value: 'none', label: 'Do not fetch', hint: 'Faster, but their folders stay empty' },
] as const;
const KEEP = [
  { value: 'uncommitted', label: 'Edits and new files', hint: 'Ignored files, such as .env, may go' },
  { value: 'tracked', label: 'Edits only', hint: 'New files that were never added to Git may go' },
  { value: 'any', label: 'Anything of yours', hint: 'Ignored files too, except installed packages and build output' },
] as const;
const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;
const DAYS = (value: number) => (value === 1 ? 'day' : 'days');

export function WorktreesSettings({ projects = [], root, onOpen, onOpenThread }: {
  projects?: Project[]; root?: string; onOpen?: (path: string) => Promise<unknown>; onOpenThread?: (id: string) => void;
}) {
  const [view, setView] = useState<WorktreeSettingsView>();
  const [error, setError] = useState('');
  const [project, setProject] = useState<string | null>(null);
  const threads = useThreadSettings();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (nativeAvailable) void api.worktreeSettings().then(setView, e => setError(errorMessage(e)));
  }, []);
  const save = useCallback(async (patch: Partial<WorktreeSettings>) => {
    if (!view) return;
    const before = view;
    setView({ ...view, settings: { ...view.settings, ...patch } });
    try { setView(await api.worktreeSettings({ ...view.settings, ...patch })); setError(''); }
    catch (e) { setView(before); throw e; }
  }, [view]);
  const quietly = (patch: Partial<WorktreeSettings>) => void save(patch).catch(e => setError(errorMessage(e)));

  const where = resolveThreadSettings(threads, project).newThreadWorkspace;
  const own = isThreadSettingOverridden(threads, project, 'newThreadWorkspace');
  const settings = view?.settings;
  const prefix = settings?.branchPrefix ?? '';
  return <SettingsPage title="Worktrees" description="Give threads their own copy of a project, so several can work at once without touching each other's files."
    scope={<ProjectScope projects={projects} value={project} onChange={setProject} label="New threads in" />}>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <SettingsSection title="New threads">
      <SettingsRow title="New threads work in" note={project ? (own ? 'Set for this project' : 'Same as all projects') : undefined}
        description={where === 'worktree' ? 'Each thread starts on a new branch in its own folder. Your checkout stays as it is.'
          : where === 'ask' ? 'You choose in the composer before the first message.' : 'Threads share the project folder and the branch that is checked out there.'}
        onReset={project && own ? () => resetScopedThreadSetting(project, 'newThreadWorkspace') : !project && where !== 'current' ? () => updateScopedThreadSetting(null, 'newThreadWorkspace', 'current') : undefined}
        control={<Choice label="New threads work in" value={where} options={WHERE} onChange={value => updateScopedThreadSetting(project, 'newThreadWorkspace', value)} />} />
    </SettingsSection>
    {!nativeAvailable ? <SettingsEmpty icon={<FolderGit2 size={20} />} title="Worktrees need the desktop app" /> : <>
      {settings && <Creation settings={settings} view={view} prefix={prefix} save={save} quietly={quietly} />}
      <Repositories root={root} revision={revision} onOpen={onOpen} onOpenThread={onOpenThread} />
      {settings && <Cleanup settings={settings} last={view.report} quietly={quietly}
        onCleaned={report => { setView({ ...view, report }); setRevision(value => value + 1); }} />}
    </>}
  </SettingsPage>;
}

function Creation({ settings, view, prefix, save, quietly }: {
  settings: WorktreeSettings; view: WorktreeSettingsView; prefix: string;
  save: (patch: Partial<WorktreeSettings>) => Promise<void>; quietly: (patch: Partial<WorktreeSettings>) => void;
}) {
  return <SettingsSection title="How they are made" description="These apply to every project.">
    <SettingsRow title="Folder" description="Each project gets a folder of its own in here."
      onReset={settings.location ? () => quietly({ location: '' }) : undefined}
      control={id => <FolderField id={id} label="Worktree folder" title="Choose a folder for worktrees" value={settings.location} placeholder={shortPath(view.defaultLocation)} onCommit={location => save({ location })} />} />
    <SettingsRow title="Branch prefix" description={<>New branches are named after the message, such as <code>{prefix ? `${prefix}/` : ''}fix-cart-total</code>.</>}
      onReset={prefix !== 'lmcode' ? () => quietly({ branchPrefix: 'lmcode' }) : undefined}
      control={id => <TextField id={id} label="Branch prefix" mono value={prefix} placeholder="No prefix" maxLength={40} onCommit={branchPrefix => save({ branchPrefix })} />} />
    <SettingsRow title="Start from the remote branch" description="Fetches first, so new work begins at the newest commit of your team. Without a connection the last known one is used."
      control={id => <Switch id={id} label="Start from the remote branch" checked={settings.startFromRemote} onChange={startFromRemote => quietly({ startFromRemote })} />} />
    <SettingsRow title="Submodules" description="What to fetch into a new worktree when the project has submodules."
      control={id => <Select id={id} label="Submodules" value={settings.submodules} options={SUBMODULES} onChange={submodules => quietly({ submodules })} />} />
    <SettingsRow title="Files to copy along" description={<>Git leaves out ignored files. Name the ones the project needs to run, separated by commas, such as <code>.env*</code>.</>}
      control={id => <TextField id={id} label="Files to copy along" mono wide value={settings.copyFiles.join(', ')} placeholder=".env*, config/*.local.json"
        onCommit={text => save({ copyFiles: text.split(',').map(name => name.trim()).filter(Boolean) })} />} />
  </SettingsSection>;
}

/* Cleanup ---------------------------------------------------------------- */

function Cleanup({ settings, last, quietly, onCleaned }: {
  settings: WorktreeSettings; last?: WorktreeReport | null; quietly: (patch: Partial<WorktreeSettings>) => void; onCleaned: (report: WorktreeReport) => void;
}) {
  const { cleanup } = settings;
  const [plan, setPlan] = useState<WorktreeReport>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rules = cleanup.deletedThreads || cleanup.merged || cleanup.unchanged || cleanup.inactiveDays != null || cleanup.settledDays != null;
  const change = (patch: Partial<WorktreeSettings['cleanup']>) => { setPlan(undefined); quietly({ cleanup: { ...cleanup, ...patch } }); };
  async function sweep(apply: boolean) {
    setBusy(true); setError('');
    try {
      const report = await api.cleanWorktrees(apply);
      if (apply) { setPlan(undefined); onCleaned(report); } else setPlan(report);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const days = (key: 'inactiveDays' | 'settledDays', label: string, first: number) => (id: string) => <OptionalNumber id={id} label={label} numberLabel={`Days before ${label}`}
    value={cleanup[key]} first={first} min={0} max={365} unit={DAYS} onChange={value => change({ [key]: value })} />;
  return <SettingsSection title="Cleanup" description="Removes worktrees LM Code made once they match a rule. Branches and commits always stay, and a thread gets its worktree back when it continues."
    action={<button type="button" className="secondary" disabled={busy || !rules} title={rules ? undefined : 'Turn on a rule first'} onClick={() => void sweep(false)}>
      {busy ? <Loader size={14} className="spinning" aria-hidden="true" /> : null}{busy ? 'Looking…' : 'Check now'}</button>}>
    {(plan || error) && <div className="wt-plan" role="status">
      {error ? <p role="alert">{error}</p> : plan && <Plan plan={plan} busy={busy} onApply={() => void sweep(true)} onClose={() => setPlan(undefined)} />}
    </div>}
    <SettingsRow title="When its thread is deleted" control={id => <Switch id={id} label="When its thread is deleted" checked={cleanup.deletedThreads} onChange={deletedThreads => change({ deletedThreads })} />} />
    <SettingsRow title="When its branch is merged" description="The project's main branch has all of its commits."
      control={id => <Switch id={id} label="When its branch is merged" checked={cleanup.merged} onChange={merged => change({ merged })} />} />
    <SettingsRow title="When nothing was committed" description="A day after the last message, if the branch has no commits of its own."
      control={id => <Switch id={id} label="When nothing was committed" checked={cleanup.unchanged} onChange={unchanged => change({ unchanged })} />} />
    <SettingsRow title="When its thread has been settled" description="Counted from the day you marked it as done." control={days('settledDays', 'When its thread has been settled', 3)} />
    <SettingsRow title="When nothing happened in its thread" control={days('inactiveDays', 'When nothing happened in its thread', 30)} />
    <SettingsRow title="Always keep worktrees with" description="Local work that is not in a commit protects a worktree from every rule."
      control={id => <Select id={id} label="Always keep worktrees with" value={cleanup.keep} options={KEEP} onChange={keep => change({ keep })} />} />
    {last && last.at > 0 && <p className="settings-foot">Last cleanup {formatRelativeTime(last.at)}: {last.removed.length
      ? `${count(last.removed.length, 'worktree')} removed, ${formatBytes(last.removed.reduce((sum, item) => sum + item.bytes, 0))} freed`
      : 'nothing to remove'}{last.failed.length > 0 && `, ${last.failed.length} could not be removed`}.</p>}
  </SettingsSection>;
}

function Plan({ plan, busy, onApply, onClose }: { plan: WorktreeReport; busy: boolean; onApply: () => void; onClose: () => void }) {
  const bytes = plan.removed.reduce((sum, item) => sum + item.bytes, 0);
  return <>
    <div className="wt-plan-head">
      <strong>{plan.removed.length ? `${count(plan.removed.length, 'worktree')} can go${bytes ? ` · ${formatBytes(bytes)}` : ''}` : 'Nothing to clean up'}</strong>
      <span>{plan.removed.length > 0 && <button type="button" className="primary" disabled={busy} onClick={onApply}>Remove {plan.removed.length === 1 ? 'it' : 'them'}</button>}
        <button type="button" className="secondary" onClick={onClose}>Close</button></span>
    </div>
    {plan.removed.length > 0 && <ul>{plan.removed.map(item => <li key={item.path}><code title={item.path}>{item.branch}</code><span>{item.reason}</span></li>)}</ul>}
    {plan.kept.length > 0 && <><p>Kept, although a rule matches:</p>
      <ul>{plan.kept.map(item => <li key={item.path}><code title={item.path}>{item.branch}</code><span>{item.reason}</span></li>)}</ul></>}
  </>;
}

/* The worktrees there are ------------------------------------------------ */

function Repositories({ root, revision, onOpen, onOpenThread }: { root?: string; revision: number; onOpen?: (path: string) => Promise<unknown>; onOpenThread?: (id: string) => void }) {
  const [found, setFound] = useState<WorktreeRepository[]>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const id = ++latest.current;
    setLoading(true);
    try { const next = await api.worktreeOverview(); if (id === latest.current) { setFound(next); setError(''); } }
    catch (e) { if (id === latest.current) setError(errorMessage(e)); }
    finally { if (id === latest.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); return () => { latest.current++; }; }, [load, revision]);
  // The project that is open comes first.
  const ordered = useMemo(() => [...(found ?? [])].sort((a, b) => Number(b.worktrees.some(item => item.path === root)) - Number(a.worktrees.some(item => item.path === root))), [found, root]);
  const total = ordered.reduce((sum, repository) => sum + repository.worktrees.filter(item => !item.main).length, 0);
  return <SettingsSection title="Your worktrees" plain
    description={found && (total ? `${count(total, 'worktree')} in ${count(ordered.filter(item => item.worktrees.length > 1).length, 'project')}.` : 'None yet. A project appears here with its checkout.')}
    action={<button type="button" className="secondary icon-only" aria-label="Refresh worktrees" title="Refresh" disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'spinning' : undefined} /></button>}>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!found && !error && <p className="wt-loading" role="status">Reading your projects…</p>}
    {found && !ordered.length && <SettingsEmpty icon={<FolderGit2 size={20} />} title="No Git projects">Add a project that uses Git to see its worktrees.</SettingsEmpty>}
    {ordered.map(repository => <RepositoryCard key={repository.root} repository={repository} root={root} onFound={setFound} onChanged={load} onOpen={onOpen} onOpenThread={onOpenThread} />)}
  </SettingsSection>;
}

function RepositoryCard({ repository, root, onFound, onChanged, onOpen, onOpenThread }: {
  repository: WorktreeRepository; root?: string; onFound: (next: WorktreeRepository[]) => void; onChanged: () => Promise<void>;
  onOpen?: (path: string) => Promise<unknown>; onOpenThread?: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const add = useRef<HTMLButtonElement>(null);
  const missing = repository.worktrees.some(item => item.missing);
  const attempt = async (task: () => Promise<unknown>, done = '') => {
    setError(''); setNotice('');
    try { await task(); setNotice(done); return true; } catch (e) { setError(errorMessage(e)); return false; }
  };
  return <div className="wt-card">
    <div className="wt-card-head">
      <div><h3>{repository.name}</h3><code title={repository.root}>{shortPath(repository.root)}</code></div>
      {missing && <button type="button" className="secondary" onClick={() => void attempt(async () => { await api.workspaceGitAction(repository.root, { action: 'worktreePrune' }); await onChanged(); }, 'Forgot the worktrees whose folders are gone.')}>Forget missing</button>}
      <button ref={add} type="button" className="secondary" aria-expanded={adding} onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" /> Add worktree</button>
      <Popover open={adding} onClose={() => setAdding(false)} anchor={add} align="end" role="dialog" label={`Add a worktree to ${repository.name}`} className="wt-add">
        <AddWorktree repository={repository} onAdded={async text => { setAdding(false); setNotice(text); await onChanged(); }} />
      </Popover>
    </div>
    {error && <p className="wt-card-note" role="alert">{error}</p>}
    {notice && <p className="wt-card-note" role="status">{notice}</p>}
    <ul>{repository.worktrees.map(item => <WorktreeRow key={item.path} item={item} open={item.path === root} attempt={attempt}
      onFound={onFound} onOpen={onOpen} onOpenThread={onOpenThread} />)}</ul>
    {repository.resting > 0 && <p className="wt-card-foot"><Archive size={13} aria-hidden="true" /> {count(repository.resting, 'thread')} had {repository.resting === 1 ? 'its' : 'their'} worktree cleaned up. It comes back with the next message.</p>}
  </div>;
}

function WorktreeRow({ item, open, attempt, onFound, onOpen, onOpenThread }: {
  item: WorktreeEntry; open: boolean; attempt: (task: () => Promise<unknown>, done?: string) => Promise<boolean>;
  onFound: (next: WorktreeRepository[]) => void; onOpen?: (path: string) => Promise<unknown>; onOpenThread?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState<WorktreeDetails>();
  const [problem, setProblem] = useState('');
  const [menu, setMenu] = useState(false);
  const [removing, setRemoving] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const name = item.branch || (item.detached ? `Detached at ${item.head.slice(0, 7)}` : 'No branch');
  const thread = item.threads.find(entry => entry.id === item.made?.conversation) ?? (item.main ? undefined : item.threads[0]);
  async function look() {
    setProblem('');
    try { setDetails(await api.worktreeDetails(item.path)); } catch (e) { setProblem(errorMessage(e)); }
  }
  const toggle = () => { if (!expanded && !item.missing) void look(); setExpanded(!expanded); };
  const running = item.threads.some(entry => entry.running);
  return <li className="wt-item">
    <div className="wt-row">
      <button type="button" className="wt-row-main" aria-expanded={expanded} aria-controls={expanded ? panel : undefined} disabled={item.missing} onClick={toggle}>
        <ChevronRight size={14} className="wt-chevron" aria-hidden="true" />
        {item.main ? <Laptop size={15} aria-hidden="true" /> : <FolderGit2 size={15} aria-hidden="true" />}
        <span className="wt-row-text">
          <span className="wt-row-name"><span>{name}</span>
            {item.main && <em>Project folder</em>}
            {open && <em>Open now</em>}
            {running && <em data-tone="accent">Working</em>}
            {item.locked && <em><Lock size={10} aria-hidden="true" /> Locked</em>}
            {item.missing && <em data-tone="error">Folder missing</em>}
          </span>
          <span className="wt-row-sub">{thread ? historyTitle(thread.title) : item.main ? count(item.threads.length, 'thread') : 'No thread'}
            {!item.main && <> · <span title={item.path}>{shortPath(item.path)}</span></>}</span>
        </span>
      </button>
      <button ref={more} type="button" className="icon-button" aria-label={`More for ${name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis size={15} /></button>
      <Popover open={menu} onClose={() => setMenu(false)} anchor={more} align="end" role="menu" label={`Actions for ${name}`} className="ui-menu" onKeyDown={menuKeys}>
        {thread && onOpenThread && <button type="button" role="menuitem" onClick={() => { setMenu(false); onOpenThread(thread.id); }}><MessageSquare size={14} aria-hidden="true" /> Open its thread</button>}
        {onOpen && !item.missing && !open && <button type="button" role="menuitem" onClick={() => { setMenu(false); void attempt(() => onOpen(item.path)); }}><GitBranch size={14} aria-hidden="true" /> Start a thread here</button>}
        <button type="button" role="menuitem" disabled={item.missing} onClick={() => { setMenu(false); void attempt(() => api.showWorktree(item.path)); }}><FolderOpen size={14} aria-hidden="true" /> Show folder</button>
        {!item.main && !item.missing && <><hr />
          <button type="button" role="menuitem" className="is-danger" disabled={item.locked || running} title={running ? 'Its thread is working' : item.locked ? 'Unlock it with Git first' : undefined}
            onClick={() => { setMenu(false); setRemoving(true); setExpanded(true); void look(); }}><Trash2 size={14} aria-hidden="true" /> Remove…</button></>}
      </Popover>
    </div>
    {expanded && <div id={panel} className="wt-details">
      {problem ? <p role="alert">{problem}</p> : !details ? <p role="status">Reading…</p> : <>
        {removing && <RemoveWorktree item={item} details={details} onCancel={() => setRemoving(false)}
          onRemove={async deleteBranch => { if (await attempt(async () => { onFound(await api.removeWorktree(item.path, true, deleteBranch)); notifyGitBranchChanged(); }, `Removed ${name}.`)) setRemoving(false); }} />}
        <dl>
          <div><dt>Last commit</dt><dd>{details.subject || 'None'}{details.date && <small> {formatRelativeTime(Date.parse(details.date))}</small>}</dd></div>
          {!item.main && <div><dt>Compared to the main branch</dt><dd>{details.merged ? 'Everything is merged' : details.ahead != null ? count(details.ahead, 'commit') + ' ahead' : 'Unknown'}</dd></div>}
          <div><dt>Not committed</dt><dd>{details.edited + details.new === 0 ? 'Nothing' : [details.edited && count(details.edited, 'changed file'), details.new && count(details.new, 'new file')].filter(Boolean).join(', ')}</dd></div>
          <div><dt>Size</dt><dd>{details.more ? 'More than ' : ''}{formatBytes(details.bytes)}</dd></div>
          {item.made && <div><dt>Made</dt><dd>{formatRelativeTime(item.made.createdAt)} from {item.made.base}</dd></div>}
        </dl>
        {details.files.length > 0 && <ul className="wt-files">{details.files.map(line => <li key={line}><b data-kind={line.slice(0, 2).trim() || 'M'}>{line.slice(0, 2).trim().replace('??', 'new') || 'M'}</b><code>{line.slice(3)}</code></li>)}
          {details.edited + details.new > details.files.length && <li>and {details.edited + details.new - details.files.length} more</li>}</ul>}
      </>}
    </div>}
  </li>;
}

function RemoveWorktree({ item, details, onCancel, onRemove }: { item: WorktreeEntry; details: WorktreeDetails; onCancel: () => void; onRemove: (deleteBranch: boolean) => Promise<void> }) {
  const [branch, setBranch] = useState(details.merged);
  const [busy, setBusy] = useState(false);
  const changed = details.edited + details.new;
  const lost = [changed > 0 && `${count(changed, 'uncommitted file')}`, branch && !details.merged && details.ahead ? `${count(details.ahead, 'commit')} that ${details.ahead === 1 ? 'is' : 'are'} not merged` : ''].filter(Boolean);
  return <div className="wt-remove" role="group" aria-label={`Remove ${item.branch || item.path}`}>
    <strong>Remove this worktree?</strong>
    <p>{lost.length ? <b>This deletes {lost.join(' and ')} for good.</b> : 'Everything in it is committed.'} {item.threads.length > 0 && 'Its thread stays. '}{!branch && 'The branch and its commits stay.'}</p>
    {item.branch && <label><input type="checkbox" checked={branch} onChange={event => setBranch(event.target.checked)} /> Delete the branch <code>{item.branch}</code> too</label>}
    <span className="wt-remove-actions">
      <button type="button" className="secondary danger" disabled={busy} onClick={() => { setBusy(true); void onRemove(branch).finally(() => setBusy(false)); }}>{busy ? 'Removing…' : 'Remove worktree'}</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
    </span>
  </div>;
}

/** For branches you want to look at yourself. Threads make their own. */
function AddWorktree({ repository, onAdded }: { repository: WorktreeRepository; onAdded: (notice: string) => Promise<void> }) {
  const [kind, setKind] = useState<'new' | 'existing'>('new');
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState('');
  const [base, setBase] = useState('');
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    void api.workspaceGitAction<GitReview>(repository.root, { action: 'branchInfo' }).then(info => { if (current) setBranches(info.branches ?? []); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, [repository.root]);
  const used = new Set(repository.worktrees.map(item => item.branch));
  const free = branches.filter(name => !used.has(name));
  const suggested = suggestedWorktreePath(repository.root, branch);
  async function submit() {
    const name = branch.trim(), folder = path.trim() || suggested;
    if (!name || !folder) return;
    setBusy(true); setError('');
    try {
      await api.workspaceGitAction(repository.root, { action: 'worktreeAdd', path: folder, branch: name, createBranch: kind === 'new', ...(kind === 'new' && base && { base }) });
      await onAdded(`Added ${name}.`);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <strong>Add a worktree</strong>
    <Choice label="Branch" value={kind} options={[{ value: 'new', label: 'New branch' }, { value: 'existing', label: 'Existing branch' }]} onChange={next => { setKind(next); setBranch(''); }} />
    {kind === 'new' ? <>
      <label>Branch name<input data-autofocus type="text" value={branch} placeholder="feature/checkout" autoComplete="off" spellCheck={false} onChange={event => setBranch(event.target.value)} /></label>
      <label>Start from<Select label="Start from" value={base} align="start" searchable={branches.length > 8} onChange={setBase}
        options={[{ value: '', label: 'Current commit' }, ...branches.map(name => ({ value: name, label: name }))]} /></label>
    </> : <label>Branch<Select label="Existing branch" value={branch} align="start" searchable={free.length > 8} onChange={setBranch}
      placeholder={free.length ? 'Choose a branch' : 'Every branch is checked out'} options={free.map(name => ({ value: name, label: name }))} /></label>}
    <label>Folder<input type="text" value={path} placeholder={suggested || '../my-project-feature'} autoComplete="off" spellCheck={false} onChange={event => setPath(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={busy || !branch.trim()}>{busy ? 'Adding…' : 'Add worktree'}</button>
  </form>;
}
