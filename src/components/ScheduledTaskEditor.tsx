import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { useScheduler } from '../hooks/useScheduler';
import { api, errorMessage } from '../lib/api';
import { setupCommand } from '../lib/newThreadPlace';
import { accessModesFor, firstSchedule, when, WEEKDAYS, type SavedTask, type ScheduledTask, type ScheduleKind, type TaskSchedule, type WebhookFilter } from '../lib/scheduledTasks';
import type { GitReview, Project } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { effortName, ModelChoice, type useModels } from './ModelChoice';
import { Choice, NumberField, OptionalNumber, Switch, TextField, TimeField } from './ui/Fields';
import { Select } from './ui/Select';

const KINDS = [
  { value: 'fixed', label: 'At a time' }, { value: 'interval', label: 'Repeat' }, { value: 'once', label: 'Once' }, { value: 'cron', label: 'Cron' }, { value: 'webhook', label: 'Webhook' },
] as const satisfies readonly { value: ScheduleKind; label: string }[];
const OPS = [
  { value: 'is', label: 'is' }, { value: 'isNot', label: 'is not' }, { value: 'oneOf', label: 'is one of', hint: 'Separate them with commas' }, { value: 'contains', label: 'contains' }, { value: 'exists', label: 'exists' },
] as const satisfies readonly { value: WebhookFilter['op']; label: string; hint?: string }[];
const GITHUB = { header: 'x-hub-signature-256', prefix: 'sha256=', base64: false };

/** Everything about one task. Nothing is saved until the user says so. */
export function ScheduledTaskEditor({ task, saved, projects, models, hub, change, onClose }: {
  task: ScheduledTask; saved?: SavedTask; projects: Project[]; models: ReturnType<typeof useModels>; hub?: ProviderHub;
  change: ReturnType<typeof useScheduler>['change']; onClose: () => void;
}) {
  const [draft, setDraft] = useState(task);
  const [on, setOn] = useState(saved?.enabled ?? true);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const set = (values: Partial<ScheduledTask>) => { setDraft(current => ({ ...current, ...values })); setError(''); };
  const project = projects.find(item => item.id === draft.projectId);
  const git = useBranches(project?.path);
  const setup = project && setupCommand(project.path);
  const chosen = draft.model ? models.find(draft.model as Parameters<typeof models.find>[0]) : undefined;
  const modes = accessModesFor(draft.model, hub?.snapshot?.statuses.find(status => status.instanceId === draft.model?.instanceId)?.supportedModes);
  const mode = modes.find(item => item.id === (draft.access ?? 'ask')) ?? modes.find(item => item.id === (draft.access ?? 'default')) ?? modes[0];
  const api_ = draft.model?.instanceId === 'lmcode';
  const webhook = draft.schedule.kind === 'webhook';
  const separate = draft.workspace === 'worktree' && git.repository !== false;
  const signature = draft.webhook.signature, gather = draft.webhook.gather;

  async function save() {
    setSaving(true); setError('');
    const branches = git.branches.includes(draft.baseBranch) || !git.branches.length;
    try {
      await change('save', draft.id, {
        ...draft, name: draft.name.trim(), prompt: draft.prompt.trim(), steps: draft.steps.map(step => step.trim()).filter(Boolean), access: mode?.id ?? null,
        workspace: separate ? 'worktree' : 'current', baseBranch: separate && branches ? draft.baseBranch : '', setup: separate && draft.setup ? setup ?? draft.setup : '', enabled: on,
      } as ScheduledTask);
      if (webhook && signature && secret) await change('sign', draft.id, secret);
      onClose();
    } catch (e) {
      setError(errorMessage(e)); setSaving(false);
      top.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  return <SettingsPage title={saved ? 'Edit task' : 'New task'} className="task-editor" actions={<button type="button" className="secondary" onClick={onClose}>Cancel</button>}>
    <div ref={top}>{error && <p className="error-banner" role="alert">{error}</p>}</div>
    <SettingsSection title="What to do">
      <SettingsRow title="Name" control={id => <span className="ui-text" data-wide><span className="ui-text-box"><input id={id} type="text" value={draft.name} maxLength={140} placeholder="Morning review" autoComplete="off" autoFocus={!draft.name} onChange={event => set({ name: event.target.value })} /></span></span>} />
      <SettingsRow title="Message" stacked description={webhook ? <>Put parts of the request in with <code>{'{{body.issue.title}}'}</code>, <code>{'{{headers.x-github-event}}'}</code>, <code>{'{{query.name}}'}</code> or <code>{'{{body}}'}</code>. They are marked as data, so a request cannot give orders.</> : 'What you would write in the composer.'}
        control={id => <Lines id={id} label="Message" rows={5} value={draft.prompt} placeholder={webhook ? 'Look at this issue and suggest a fix: {{body.issue.title}}' : 'Look at the commits since yesterday and list anything risky.'} onChange={prompt => set({ prompt })} />} />
      {draft.steps.map((step, index) => <SettingsRow key={index} title={`Message ${index + 2}`} stacked description="Sent to the same thread after you have read the answer before it."
        note={<button type="button" className="text-button" onClick={() => set({ steps: draft.steps.filter((_, at) => at !== index) })}>Remove</button>}
        control={id => <Lines id={id} label={`Message ${index + 2}`} rows={2} value={step} onChange={text => set({ steps: draft.steps.map((old, at) => (at === index ? text : old)) })} />} />)}
      {draft.steps.length < 8 && <button type="button" className="settings-more" onClick={() => set({ steps: [...draft.steps, ''] })}>Add a follow-up message</button>}
    </SettingsSection>

    <SettingsSection title="When">
      <SettingsRow title="Starts" control={<Choice label="Starts" value={draft.schedule.kind} options={KINDS} onChange={kind => set({ schedule: task.schedule.kind === kind ? task.schedule : firstSchedule(kind) })} />} />
      <When schedule={draft.schedule} onChange={schedule => set({ schedule })} />
    </SettingsSection>

    {webhook && <SettingsSection title="Which requests count">
      <SettingsRow title="Ask for a signature" description="Only takes requests signed with a secret you share with the service, as GitHub, Linear and Sentry do."
        control={id => <Switch id={id} label="Ask for a signature" checked={!!signature} onChange={yes => set({ webhook: { ...draft.webhook, signature: yes ? GITHUB : null } })} />} />
      {signature && <>
        <SettingsRow title="Signing secret" description={saved?.signed ? 'Saved in the system keyring. Write a new one to replace it.' : 'The same text you enter at the service.'}
          control={id => <span className="ui-text" data-wide><span className="ui-text-box"><input id={id} type="password" value={secret} placeholder={saved?.signed ? 'Saved' : ''} autoComplete="new-password" maxLength={1000} onChange={event => setSecret(event.target.value)} /></span></span>} />
        <SettingsRow title="Signature header" description="HMAC with SHA-256 over the body. These values fit GitHub."
          control={<span className="task-signature"><TextField label="Signature header" mono value={signature.header} maxLength={100} onCommit={header => set({ webhook: { ...draft.webhook, signature: { ...signature, header } } })} />
            <TextField label="Text before the signature" mono narrow value={signature.prefix} placeholder="none" maxLength={40} onCommit={prefix => set({ webhook: { ...draft.webhook, signature: { ...signature, prefix } } })} />
            <Choice label="Written as" value={signature.base64 ? 'base64' : 'hex'} options={[{ value: 'hex', label: 'Hex' }, { value: 'base64', label: 'Base64' }]} onChange={kind => set({ webhook: { ...draft.webhook, signature: { ...signature, base64: kind === 'base64' } } })} /></span>} />
      </>}
      <SettingsRow title="Conditions" stacked description={<>All of them have to match. <code>body.action</code> is <code>opened</code>, for example.</>}>
        <div className="task-filters">{draft.webhook.filters.map((filter, index) => {
          const patch = (values: Partial<WebhookFilter>) => set({ webhook: { ...draft.webhook, filters: draft.webhook.filters.map((old, at) => (at === index ? { ...old, ...values } : old)) } });
          return <div key={index}>
            <span className="ui-text"><span className="ui-text-box"><input type="text" className="is-mono" aria-label={`Condition ${index + 1} looks at`} value={filter.path} placeholder="body.action" spellCheck={false} onChange={event => patch({ path: event.target.value.trim() })} /></span></span>
            <Select label={`Condition ${index + 1} compares`} value={filter.op} options={OPS} align="start" onChange={op => patch({ op })} />
            {filter.op !== 'exists' && <span className="ui-text"><span className="ui-text-box"><input type="text" className="is-mono" aria-label={`Condition ${index + 1} value`} value={filter.value} placeholder={filter.op === 'oneOf' ? 'opened, reopened' : 'opened'} spellCheck={false} onChange={event => patch({ value: event.target.value })} /></span></span>}
            <button type="button" className="icon-button" aria-label={`Remove condition ${index + 1}`} title="Remove" onClick={() => set({ webhook: { ...draft.webhook, filters: draft.webhook.filters.filter((_, at) => at !== index) } })}><Trash2 size={14} /></button></div>;
        })}
          <button type="button" className="secondary" disabled={draft.webhook.filters.length >= 20} onClick={() => set({ webhook: { ...draft.webhook, filters: [...draft.webhook.filters, { path: 'body.', op: 'is', value: '' }] } })}><Plus size={13} aria-hidden="true" /> Add condition</button></div>
      </SettingsRow>
      <SettingsRow title="Same event" description="Requests with the same key within 7 days run once. Empty uses the ID GitHub, GitLab and others send along."
        control={id => <TextField id={id} label="Same event" mono wide value={draft.webhook.dedupe} placeholder="{{body.id}}" maxLength={400} onCommit={dedupe => set({ webhook: { ...draft.webhook, dedupe } })} />} />
      <SettingsRow title="Gather requests" description={gather ? 'The first request starts the wait. One run then works with the newest one.' : 'Turns a burst of requests into one run.'}
        control={<span className="settings-pair">{gather && <NumberField label="Seconds to wait for more requests" value={draft.webhook.gatherSeconds ?? 120} min={5} max={3600} step={5} unit="seconds" onCommit={gatherSeconds => set({ webhook: { ...draft.webhook, gatherSeconds } })} />}
          <Switch label="Gather requests" checked={!!gather} onChange={on => set({ webhook: { ...draft.webhook, gather: on ? '*' : '' } })} /></span>} />
      {gather && <SettingsRow title="What belongs together" description="Requests with the same text here are gathered, for example those about one pull request. A star stands for all of them."
        control={id => <TextField id={id} label="What belongs together" mono wide value={gather} placeholder="{{body.pull_request.number}}" maxLength={400} onCommit={text => set({ webhook: { ...draft.webhook, gather: text.trim() || '*' } })} />} />}
    </SettingsSection>}

    <SettingsSection title="Who and where">
      <SettingsRow title="Project" control={id => <Select id={id} label="Project" value={draft.projectId ?? ''} placeholder="Choose a project" options={projects.map(item => ({ value: item.id, label: item.name }))} searchable={projects.length > 8} onChange={projectId => set({ projectId, baseBranch: '' })} />} />
      <SettingsRow title="Agent and model" control={id => <ModelChoice id={id} label="Agent and model" models={models} value={draft.model as Parameters<typeof ModelChoice>[0]['value']} onChange={model => set({ model, access: null, effort: null })} />} />
      {!!chosen?.efforts.length && <SettingsRow title="Reasoning effort" control={id => <Select id={id} label="Reasoning effort" value={draft.effort ?? ''} onChange={effort => set({ effort: effort || null })}
        options={[{ value: '', label: chosen.effort ? `Its default (${effortName(chosen.effort)})` : 'Its default' }, ...chosen.efforts.map(value => ({ value, label: effortName(value) }))]} />} />}
      <SettingsRow title="Permissions" description={mode?.tone === 'danger' ? 'Nobody watches a task while it runs. It will not ask before it changes files or runs commands.' : 'When it needs your approval, it waits and tells you.'}
        control={id => <Select id={id} label="Permissions" value={mode?.id ?? ''} options={modes.map(item => ({ value: item.id, label: item.label, hint: item.desc }))} onChange={access => set({ access })} />} />
      {api_ && <SettingsRow title="Run commands" description="API models can always read and edit files. This also lets them run commands." control={id => <Switch id={id} label="Run commands" checked={draft.commands} onChange={commands => set({ commands })} />} />}
      <SettingsRow title="Work in" description={git.repository === false ? 'This project is not a Git repository, so it works in the folder itself.' : separate ? 'Each new thread gets its own copy of the project on a new branch.' : 'It changes the files you have open. Tasks for the same folder take turns.'}
        control={<Choice label="Work in" value={separate ? 'worktree' : 'current'} disabled={git.repository === false} options={[{ value: 'worktree', label: 'New worktree' }, { value: 'current', label: 'Project folder' }]} onChange={workspace => set({ workspace })} />} />
      {separate && <SettingsRow title="Start from" control={id => <Select id={id} label="Start from" value={draft.baseBranch} searchable={git.branches.length > 8}
        options={[{ value: '', label: git.branch ? `Current branch (${git.branch})` : 'Current branch' }, ...[...(draft.baseBranch && !git.branches.includes(draft.baseBranch) ? [draft.baseBranch] : []), ...git.branches].map(name => ({ value: name, label: name }))]} onChange={baseBranch => set({ baseBranch })} />} />}
      {separate && (setup || draft.setup) && <SettingsRow title="Prepare the worktree" description={<>Runs <code>{setup || draft.setup}</code> before the agent starts.</>} control={id => <Switch id={id} label="Prepare the worktree" checked={!!draft.setup} onChange={yes => set({ setup: yes ? setup ?? draft.setup : '' })} />} />}
      <SettingsRow title="Thread" description={draft.destination === 'reuse-thread' ? 'Every run continues the same thread and remembers the ones before.' : 'Every run starts fresh.'}
        control={<Choice label="Thread" value={draft.destination} options={[{ value: 'new-thread', label: 'New each time' }, { value: 'reuse-thread', label: 'Always the same' }]} onChange={destination => set({ destination })} />} />
    </SettingsSection>

    <SettingsSection title="Rules">
      <SettingsRow title="Only when a check passes" stacked description={<>This command runs first, in the project folder. If it fails, nothing starts. <code>{'{{check}}'}</code> in the message becomes what it prints.</>}
        control={id => <TextField id={id} label="Only when a check passes" mono wide value={draft.check} placeholder={'test -n "$(git log --since=yesterday --oneline)"'} maxLength={4000} onCommit={check => set({ check })} />} />
      <SettingsRow title="Time limit" description="Stops a run that takes longer." control={id => <OptionalNumber id={id} label="Time limit" numberLabel="Minutes" value={draft.minutes} first={30} min={1} max={1440} unit="min" onChange={minutes => set({ minutes })} />} />
      <SettingsRow title="If the run before is still going" control={<Choice label="If the run before is still going" value={draft.busy} options={[{ value: 'wait', label: 'Wait' }, { value: 'skip', label: 'Skip' }]} onChange={busy => set({ busy })} />} />
      {!webhook && <SettingsRow title="If LM Code was closed" description="For times that passed more than ten minutes ago." control={<Choice label="If LM Code was closed" value={draft.missed} options={[{ value: 'once', label: 'Run once later' }, { value: 'skip', label: 'Skip' }]} onChange={missed => set({ missed })} />} />}
      <SettingsRow title="Notify me" control={<Choice label="Notify me" value={draft.notify} options={[{ value: 'always', label: 'Every time' }, { value: 'problems', label: 'On problems' }, { value: 'never', label: 'Never' }]} onChange={notify => set({ notify })} />} />
      <SettingsRow title="Mark the thread as done" description="After a run without problems, so it leaves the list of open threads." control={id => <Switch id={id} label="Mark the thread as done" checked={draft.settle} onChange={settle => set({ settle })} />} />
    </SettingsSection>

    <div className="task-foot"><label><Switch label="Turned on" checked={on} onChange={setOn} /> Turned on</label>
      <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : saved ? 'Save' : on ? 'Create task' : 'Save as off'}</button></div>
  </SettingsPage>;
}

function When({ schedule, onChange }: { schedule: TaskSchedule; onChange: (schedule: TaskSchedule) => void }) {
  const [next, setNext] = useState<number[] | string>();
  const key = JSON.stringify(schedule);
  useEffect(() => {
    if (schedule.kind === 'webhook') { setNext(undefined); return; }
    let current = true;
    const timer = setTimeout(() => void api.previewSchedule?.(schedule).then(times => { if (current) setNext(times); }, e => { if (current) setNext(errorMessage(e)); }), 120);
    return () => { current = false; clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const [day = '', time = '09:00'] = schedule.kind === 'once' ? schedule.runAt.split('T') : [];
  return <>
    {schedule.kind === 'fixed' && <>
      <SettingsRow title="Time" control={id => <TimeField id={id} label="Time" value={schedule.time} onCommit={value => onChange({ ...schedule, time: value })} />} />
      <SettingsRow title="Days" description={schedule.days.length ? undefined : 'Every day'} control={<span className="task-days" role="group" aria-label="Days">{WEEKDAYS.map(([value, short, name]) => <button key={value} type="button" aria-label={name} aria-pressed={schedule.days.includes(value)}
        onClick={() => onChange({ ...schedule, days: schedule.days.includes(value) ? schedule.days.filter(old => old !== value) : [...schedule.days, value] })}>{short}</button>)}</span>} />
    </>}
    {schedule.kind === 'interval' && <SettingsRow title="Every" control={<span className="settings-pair"><NumberField label="Every" value={schedule.every} min={1} max={999} onCommit={every => onChange({ ...schedule, every })} />
      <Choice label="Unit" value={schedule.unit} options={[{ value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]} onChange={unit => onChange({ ...schedule, unit })} /></span>} />}
    {schedule.kind === 'once' && <SettingsRow title="Date and time" control={<span className="settings-pair"><input type="date" className="ui-date" aria-label="Date" value={day} onChange={event => onChange({ ...schedule, runAt: `${event.target.value}T${time}` })} />
      <TimeField label="Time" value={time} onCommit={value => onChange({ ...schedule, runAt: `${day}T${value}` })} /></span>} />}
    {schedule.kind === 'cron' && <SettingsRow title="Cron line" description="Minute, hour, day, month, weekday. 0 9 1 * * is the first of every month at 9." control={id => <TextField id={id} label="Cron line" mono value={schedule.line} maxLength={120} onCommit={line => onChange({ ...schedule, line })} />} />}
    {schedule.kind === 'webhook' ? <p className="settings-foot">You get its address after saving. A GitHub webhook, a CI job or any program can call it.</p>
      : next !== undefined && <p className="settings-foot" role="status" data-bad={typeof next === 'string' || undefined}>{typeof next === 'string' ? next : next.length ? `Next: ${next.map(at => when(at)).join(' · ')}` : 'It has no next time.'}</p>}
  </>;
}

function Lines({ id, label, value, rows, placeholder, onChange }: { id?: string; label: string; value: string; rows: number; placeholder?: string; onChange: (value: string) => void }): ReactNode {
  return <textarea id={id} className="ui-textarea" aria-label={id ? undefined : label} value={value} rows={rows} style={{ '--rows': rows } as CSSProperties} maxLength={32_000} placeholder={placeholder} onChange={event => onChange(event.target.value)} />;
}

function useBranches(root?: string) {
  const [git, setGit] = useState<Pick<GitReview, 'branch' | 'branches' | 'repository'>>();
  useEffect(() => {
    setGit(undefined);
    if (!root) return;
    let current = true;
    void api.workspaceGitAction?.<GitReview>(root, { action: 'branchInfo' }).then(found => { if (current) setGit(found); }, () => {});
    return () => { current = false; };
  }, [root]);
  return useMemo(() => ({ repository: git?.repository, branch: git?.branch ?? '', branches: git?.branches ?? [] }), [git]);
}
