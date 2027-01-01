import { CalendarClock, ChevronDown, Clock, Copy, Pencil, Plus, Repeat, Send, Trash2, Webhook } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useScheduler } from '../hooks/useScheduler';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable as defaultNativeAvailable } from '../lib/api';
import { editable, isActive, newTask, scheduleLabel, took, when, type SavedTask, type ScheduledTask, type TaskDelivery, type TaskRun } from '../lib/scheduledTasks';
import type { ModelSelection, Project, ProviderConnection } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsSection, ProjectScope } from '../settings/ui';
import { formatCompactModelName } from '../lib/providerHub';
import { useModels } from './ModelChoice';
import { ScheduledTaskEditor } from './ScheduledTaskEditor';
import type { Page } from './Sidebar';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice, Switch } from './ui/Fields';
import { MoreMenu } from './ui/Menu';
import './ScheduledTasksSettings.css';

export interface ScheduledTasksSettingsProps {
  projects: Project[];
  activeProjectId?: string | null;
  nativeAvailable?: boolean;
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  onOpenRun?: (id: string) => void;
  onStartInChat?: (prompt: string) => void;
  onNavigate?: (page: Page) => void;
}

const STATUS: Record<TaskRun['status'], string> = {
  queued: 'Waiting for its turn', running: 'Working', stopping: 'Stopping', waiting: 'Needs you', completed: 'Finished', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted', skipped: 'Skipped',
};
const TRIGGER: Record<TaskRun['trigger'], string> = { schedule: '', '': '', late: 'started late', manual: 'started by you', webhook: 'from a request' };
const OUTCOME: Record<TaskDelivery['outcome'], string> = { started: 'Started a run', gathered: 'Joined a run', filtered: 'Did not match', duplicate: 'Came before', busy: 'Was busy', refused: 'Refused' };
const TUNNEL = 'cloudflared tunnel --url http://127.0.0.1:47831';
const icons = { fixed: Clock, interval: Repeat, once: CalendarClock, cron: Clock, webhook: Webhook };

export function ScheduledTasksSettings({ projects, activeProjectId = null, nativeAvailable = defaultNativeAvailable, providerHub, providers, preferredModel, onOpenRun, onStartInChat, onNavigate }: ScheduledTasksSettingsProps) {
  const scheduler = useScheduler(nativeAvailable);
  const models = useModels({ hub: providerHub, providers, preferredModel });
  const [scope, setScope] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ task: ScheduledTask; saved?: SavedTask }>();
  const [open, setOpen] = useState<string>();
  const [stays, setStays] = useState(true);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.maintenance?.().then(view => { if (current) setStays(view.settings.closeToTray); }, () => {});
    return () => { current = false; };
  }, [nativeAvailable]);

  const shown = scheduler.tasks.filter(task => !scope || task.projectId === scope);
  const on = shown.filter(task => task.enabled).sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity));
  const off = shown.filter(task => !task.enabled);
  const create = (values: Partial<ScheduledTask> = {}) => {
    const project = scope ?? activeProjectId ?? projects[0]?.id ?? null;
    setEditing({ task: newTask({ projectId: projects.some(item => item.id === project) ? project : projects[0]?.id ?? null, model: models.usual.model, ...values }) });
  };
  if (editing) return <ScheduledTaskEditor task={editing.task} saved={editing.saved} projects={projects} models={models} hub={providerHub} change={scheduler.change} onClose={() => setEditing(undefined)} />;

  const row = (task: SavedTask) => <TaskRow key={task.id} task={task} runs={scheduler.runs.filter(run => run.taskId === task.id)}
    project={projects.find(project => project.id === task.projectId)?.name} model={task.model ? models.find(task.model as Parameters<typeof models.find>[0])?.name ?? formatCompactModelName(task.model.label || task.model.modelId || task.model.instanceId) : 'No model'}
    open={open === task.id} onToggle={() => setOpen(open === task.id ? undefined : task.id)} onEdit={() => setEditing({ task: editable(task), saved: task })}
    onCopy={() => create({ ...editable(task), id: newTask().id, name: `${task.name} copy`, createdAt: 0 })} change={scheduler.change} onOpenRun={onOpenRun} onDraft={onStartInChat} />;
  const list = (title: string, tasks: SavedTask[]) => tasks.length > 0 && <SettingsSection title={title}><ul className="task-list">{tasks.map(row)}</ul></SettingsSection>;

  return <SettingsPage title="Scheduled tasks" description="Messages that send themselves: at a time, every few hours, or when another service calls."
    scope={projects.length > 1 && scheduler.tasks.length > 0 ? <ProjectScope projects={projects} value={scope} onChange={setScope} label="Show tasks of" /> : undefined}
    actions={nativeAvailable && <button type="button" className="primary" disabled={!scheduler.ready} onClick={() => create()}><Plus size={14} aria-hidden="true" /> New task</button>}>
    {scheduler.error && <p className="error-banner" role="alert">{scheduler.error}</p>}
    {!nativeAvailable ? <SettingsEmpty icon={<CalendarClock size={20} />} title="Scheduled tasks need the desktop app" />
    : !scheduler.ready ? !scheduler.error && <p className="settings-foot" role="status">Reading…</p>
    : <>
      {on.length > 0 && !stays && <p className="task-note">Tasks run while LM Code is open. {onNavigate && <button type="button" className="text-button" onClick={() => onNavigate('maintenance')}>Keep it running when the window closes</button>}</p>}
      {list('On', on)}
      {list('Off', off)}
      {!shown.length && <SettingsEmpty icon={<CalendarClock size={20} />} title={scope ? 'No tasks for this project' : 'No scheduled tasks yet'} action={<span className="rule-starters">
        <button type="button" className="secondary" onClick={() => create({ name: 'Morning review', prompt: 'Look at the commits since yesterday morning. List anything that looks unfinished or risky, with the file and line.', schedule: { kind: 'fixed', time: '09:00', days: [1, 2, 3, 4, 5] }, check: 'test -n "$(git log --since=yesterday.midnight --oneline)"', notify: 'always' })}>Review yesterday’s commits</button>
        <button type="button" className="secondary" onClick={() => create({ name: 'Update dependencies', prompt: 'Update the dependencies to their latest compatible versions, run the tests and summarize what changed.', schedule: { kind: 'cron', line: '0 9 1 * *' } })}>Update dependencies monthly</button>
        <button type="button" className="secondary" onClick={() => create({ name: 'Look at new issues', prompt: 'A new issue was opened: {{body.issue.title}}\n\n{{body.issue.body}}\n\nFind the code it is about and suggest a fix.', schedule: { kind: 'webhook' }, webhook: { signature: null, filters: [{ path: 'body.action', op: 'is', value: 'opened' }], dedupe: '' } })}>Look at new GitHub issues</button></span>}>
        Start with one of these and change it, or make your own.</SettingsEmpty>}
    </>}
  </SettingsPage>;
}

type Change = ReturnType<typeof useScheduler>['change'];
function TaskRow({ task, runs, project, model, open, onToggle, onEdit, onCopy, change, onOpenRun, onDraft }: {
  task: SavedTask; runs: TaskRun[]; project?: string; model: string; open: boolean; onToggle: () => void; onEdit: () => void; onCopy: () => void;
  change: Change; onOpenRun?: (id: string) => void; onDraft?: (prompt: string) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const current = runs.find(isActive);
  const last = runs.find(run => !isActive(run));
  const Icon = icons[task.schedule.kind];
  const act = async (action: string, id: string, input?: Parameters<Change>[2]) => {
    setBusy(true); setError('');
    try { await change(action, id, input); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const step = current?.status === 'waiting' ? task.steps[current.step] : undefined;
  return <li className="task-row" data-off={!task.enabled || undefined}>
    <div className="task-head">
      <span className="task-icon" aria-hidden="true"><Icon size={16} /></span>
      <div className="task-copy">
        <button type="button" className="task-name" aria-expanded={open} onClick={onToggle}>{task.name || 'Task without a name'}<ChevronDown size={13} aria-hidden="true" /></button>
        <p className="task-meta"><span>{scheduleLabel(task.schedule)}</span><span>{project ?? 'No project'}</span><span>{model}</span><span>{task.workspace === 'worktree' ? 'New worktree' : 'Project folder'}</span></p>
        <p className="task-state" aria-live="polite">
          {current ? <span data-tone={current.status === 'waiting' ? 'warn' : 'work'}>{STATUS[current.status]}{current.status === 'running' && ` since ${when(current.at)}`}
            {current.conversationId && onOpenRun && <button type="button" className="text-button" onClick={() => onOpenRun(current.conversationId!)}>Open thread</button>}</span>
          : task.enabled && task.next ? <span>Next {when(task.next)}</span>
          : task.enabled && task.schedule.kind === 'webhook' ? <span>{task.endpoint ? 'Ready for requests' : 'Getting ready…'}</span> : null}
          {last && <span data-tone={['failed', 'interrupted'].includes(last.status) ? 'bad' : undefined}>Last: {STATUS[last.status].toLowerCase()} {when(last.finishedAt ?? last.at)}{last.error && last.status !== 'cancelled' && <> · {last.error}</>}</span>}
        </p>
        {error && <p className="task-error" role="alert">{error} <button type="button" className="text-button" onClick={onEdit}>Edit the task</button></p>}
      </div>
      <div className="task-tools">
        {current ? <button type="button" className="secondary" disabled={busy || current.status === 'stopping'} onClick={() => void act('cancel', current.id)}>{current.status === 'stopping' ? 'Stopping…' : 'Cancel'}</button>
          : <button type="button" className="secondary" disabled={busy} aria-label={`Run ${task.name} now`} onClick={() => void act('run', task.id)}>Run now</button>}
        <Switch label={`Turn on ${task.name}`} checked={task.enabled} disabled={busy} onChange={on => void act(on ? 'enable' : 'disable', task.id)} />
        <MoreMenu label={`Actions for ${task.name}`} items={[
          { label: 'Edit', icon: <Pencil size={14} />, onPick: onEdit, disabled: !!current && current.status !== 'waiting' && current.status !== 'queued', title: current ? 'Wait for the current run first' : undefined },
          { label: 'Duplicate', icon: <Copy size={14} />, onPick: onCopy },
          onDraft && { label: 'Use in the composer', icon: <Send size={14} />, onPick: () => onDraft(task.prompt.trim()), disabled: !task.prompt.trim() },
          null,
          { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onPick: () => setDeleting(true), disabled: !!current && ['running', 'stopping'].includes(current.status) },
        ]} />
      </div>
    </div>
    {deleting && <div className="task-step" role="alertdialog" aria-label={`Delete ${task.name}`}><p><strong>Delete this task and its history?</strong> Its threads stay.</p>
      <span><button type="button" className="secondary danger" disabled={busy} autoFocus onClick={() => void act('delete', task.id)}>Delete</button><button type="button" className="secondary" onClick={() => setDeleting(false)}>Keep it</button></span></div>}
    {step && <div className="task-step"><p><strong>Message {current!.step + 2} is ready to send.</strong> It goes to the same thread.</p><pre>{step}</pre>
      <span><button type="button" className="primary" disabled={busy} onClick={() => void act('approveStep', current!.id, { step: current!.step })}>Send it</button>
        {current!.conversationId && onOpenRun && <button type="button" className="secondary" onClick={() => onOpenRun(current!.conversationId!)}>Read the thread first</button>}</span></div>}
    {open && <TaskDetails task={task} runs={runs} change={change} onOpenRun={onOpenRun} />}
  </li>;
}

/** What happened before, and for webhooks what was sent. */
function TaskDetails({ task, runs, change, onOpenRun }: { task: SavedTask; runs: TaskRun[]; change: Change; onOpenRun?: (id: string) => void }) {
  const webhook = task.schedule.kind === 'webhook';
  const [tab, setTab] = useState<'runs' | 'requests'>('runs');
  const [all, setAll] = useState(false);
  const shown = all ? runs : runs.slice(0, 8);
  return <div className="task-details">
    {webhook && <Choice label="Show" value={tab} options={[{ value: 'runs', label: 'Runs' }, { value: 'requests', label: 'Address and requests' }]} onChange={setTab} />}
    {webhook && tab === 'requests' ? <Requests task={task} change={change} /> : <>
      {task.prompt && <p className="task-prompt">{task.prompt}</p>}
      {!runs.length ? <p className="task-none">It has not run yet.</p> : <ol className="task-runs" aria-label="Runs">{shown.map(run => <li key={run.id} data-status={run.status}>
        <span className="task-dot" aria-hidden="true" /><strong>{STATUS[run.status]}</strong>
        <span className="task-when">{when(run.at)}{took(run) && ` · ${took(run)}`}{TRIGGER[run.trigger] && ` · ${TRIGGER[run.trigger]}`}</span>
        {run.error && <span className="task-reason" title={run.error}>{run.error}</span>}
        {run.conversationId && onOpenRun && <button type="button" className="text-button" onClick={() => onOpenRun(run.conversationId!)}>Open thread</button>}
      </li>)}</ol>}
      {runs.length > shown.length && <button type="button" className="text-button" onClick={() => setAll(true)}>Show all {runs.length}</button>}
      {runs.some(run => !isActive(run)) && <ConfirmButton label="Clear history" confirm="Clear it?" className="text-button" onConfirm={() => void change('clear', task.id).catch(() => {})} />}
    </>}
  </div>;
}

function Requests({ task, change }: { task: SavedTask; change: Change }) {
  const [list, setList] = useState<TaskDelivery[]>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const read = useCallback(() => api.taskDeliveries(task.id).then(setList, e => setError(errorMessage(e))), [task.id]);
  // Every request changes the task's state, which is what this follows.
  useEffect(() => { void read(); const stop = api.onScheduler(() => void read(), () => {}); return () => { void stop.then(off => off(), () => {}); }; }, [read]);
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(''), 1600); }, () => setError('Could not copy.'));
  const act = (action: string, id: string) => void change(action, id).then(() => { setError(''); void read(); }, e => setError(errorMessage(e)));
  return <div className="task-requests">
    {error && <p className="task-error" role="alert">{error}</p>}
    {task.endpoint ? <>
      <div className="task-address"><input type="text" readOnly aria-label="Address" value={task.endpoint} onFocus={event => event.target.select()} />
        <button type="button" className="secondary" onClick={() => copy(task.endpoint!)}><Copy size={13} aria-hidden="true" /> {copied === task.endpoint ? 'Copied' : 'Copy'}</button>
        <ConfirmButton label="New address" confirm="Stop the old one?" onConfirm={() => act('rotate', task.id)} title="The old address stops working" /></div>
      <p className="task-hint">Send a POST request to it. Anyone who knows it can start this task, so keep it private{task.webhook.signature ? '' : ', or ask for a signature'}. It works on this computer. For services on the internet, run a tunnel:</p>
      <div className="task-address"><code>{TUNNEL}</code><button type="button" className="secondary" onClick={() => copy(TUNNEL)}><Copy size={13} aria-hidden="true" /> {copied === TUNNEL ? 'Copied' : 'Copy'}</button></div>
    </> : <p className="task-hint">{task.enabled ? 'The address is getting ready…' : 'Turn the task on to get its address.'}</p>}
    {list && (list.length ? <ol className="task-deliveries" aria-label="Requests">{list.map(item => <li key={item.id} data-outcome={item.outcome}><details>
      <summary><span className="task-dot" aria-hidden="true" /><strong>{OUTCOME[item.outcome]}</strong><span className="task-when">{when(item.at)}</span>{item.reason && <span className="task-reason">{item.reason}</span>}</summary>
      <pre>{[...Object.entries(item.headers).map(([name, value]) => `${name}: ${value}`), ...(Object.keys(item.query).length ? ['', `?${new URLSearchParams(item.query)}`] : []), '', pretty(item.body) || '(no body)', ...(item.cut ? ['…'] : [])].join('\n')}</pre>
      <button type="button" className="secondary" disabled={item.cut} title={item.cut ? 'This request was too long to keep' : undefined} onClick={() => act('replay', item.id)}><Send size={13} aria-hidden="true" /> Send it again</button>
    </details></li>)}</ol> : <p className="task-none">No requests yet.</p>)}
  </div>;
}
function pretty(body: string): string {
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
}
