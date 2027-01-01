import { Play, Plus, Trash2, Webhook } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { Hook } from '../lib/types';
import { SettingsLoadError } from '../settings/SettingsLayout';
import { SettingsEmpty, SettingsPage, SettingsSection } from '../settings/ui';
import { NumberField, Switch, TextArea, TextField } from './ui/Fields';
import { Select } from './ui/Select';
import './HooksSettings.css';

const EVENTS = [
  { value: 'pre_tool_use', label: 'Before a tool', hint: 'Exit code 2 stops the call. The model reads what you print to stderr.' },
  { value: 'post_tool_use', label: 'After a tool', hint: 'What you print is added to the result the model reads.' },
  { value: 'run_finished', label: 'When an answer is done', hint: 'Runs on its own. Nothing waits for it.' },
] as const satisfies readonly { value: Hook['event']; label: string; hint: string }[];
const STARTERS: { text: string; hook: Pick<Hook, 'event' | 'matcher' | 'command'> }[] = [
  { text: 'Format after every edit', hook: { event: 'post_tool_use', matcher: 'workspace_*', command: 'npx prettier --write --log-level warn . >/dev/null 2>&1' } },
  { text: 'Protect one folder', hook: { event: 'pre_tool_use', matcher: 'workspace_*', command: 'grep -q "migrations/" && { echo "Leave migrations alone." >&2; exit 2; }; exit 0' } },
];
type Trial = Awaited<ReturnType<typeof api.tryHook>>;
const blank = (): Hook => ({ id: `hook-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, event: 'pre_tool_use', matcher: '*', command: '', timeoutSecs: 30, enabled: true });

/** The user's own commands around tool calls. They are not tools, and a model never sees them. */
export function HooksSettings({ onNavigate }: { onNavigate?: (page: 'execution') => void }) {
  // Unknown until they are read. Saving replaces all of them, so a list that could not be read must not look empty.
  const [hooks, setHooks] = useState<Hook[] | null>(nativeAvailable ? null : []);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState(false);
  const [off, setOff] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    setLoadError('');
    try { const found = await api.getHooks(); if (id === request.current) setHooks(found); }
    catch (e) { if (id === request.current) setLoadError(errorMessage(e)); }
  }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void load();
    void api.getExecutionConfig?.().then(config => { if (current) setOff(config.bash?.enabled === false); }, () => {});
    return () => { current = false; request.current++; };
  }, [load]);

  /** A hook without a command is still being written, so it is not saved yet. */
  async function change(next: Hook[]) {
    const before = hooks;
    setHooks(next); setError(''); setSaved(false);
    try { await api.saveHooks(next.filter(hook => hook.command.trim())); setSaved(true); }
    catch (e) { setHooks(before); setError(errorMessage(e)); throw e; }
  }
  const patch = (id: string, value: Partial<Hook>) => change(hooks!.map(hook => (hook.id === id ? { ...hook, ...value } : hook)));

  return <SettingsPage title="Hooks" description="Your own commands before and after tools run, and when an answer is done. They run in the thread’s folder. A model cannot see or change them.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!nativeAvailable ? <SettingsEmpty icon={<Webhook size={20} />} title="Hooks need the desktop app" /> : <>
      {off && !!hooks?.length && <p className="settings-foot hook-off" role="status">None of these run, because running commands is turned off. {onNavigate && <button type="button" className="text-button" onClick={() => onNavigate('execution')}>Open Execution</button>}</p>}
      <SettingsSection title="Your hooks" description="They run for API models. Connected agents have hooks of their own." action={<>{saved && <span className="preference-note" role="status">Saved</span>}
        <button type="button" className="secondary" disabled={!hooks} onClick={() => setHooks([...(hooks ?? []), blank()])}><Plus size={14} aria-hidden="true" /> Add hook</button></>}>
        {loadError ? <SettingsLoadError what="hooks" error={loadError} onRetry={() => void load()}>
          <button type="button" className="secondary" onClick={() => { setLoadError(''); setHooks([]); }}>Start a new list</button></SettingsLoadError>
        : hooks === null ? <p className="settings-foot" role="status">Reading…</p>
        : !hooks.length ? <SettingsEmpty icon={<Webhook size={20} />} title="No hooks yet" action={<span className="rule-starters">{STARTERS.map(item => <button key={item.text} type="button" className="secondary" onClick={() => setHooks([{ ...blank(), ...item.hook, enabled: false }])}>{item.text}</button>)}</span>}>
            Start with an example and change it, or add your own.</SettingsEmpty>
        : <ul className="hook-list">{hooks.map((hook, index) => <HookCard key={hook.id} hook={hook} name={`Hook ${index + 1}`} off={off}
            onChange={value => patch(hook.id, value)} onRemove={() => void change(hooks.filter(item => item.id !== hook.id)).catch(() => {})} />)}</ul>}
      </SettingsSection>
    </>}
  </SettingsPage>;
}

function HookCard({ hook, name, off, onChange, onRemove }: { hook: Hook; name: string; off: boolean; onChange: (value: Partial<Hook>) => Promise<void>; onRemove: () => void }) {
  const [trial, setTrial] = useState<Trial | string>();
  const [running, setRunning] = useState(false);
  const event = EVENTS.find(item => item.value === hook.event) ?? EVENTS[0];
  const quietly = (value: Partial<Hook>) => { setTrial(undefined); void onChange(value).catch(() => {}); };
  async function tryIt() {
    setRunning(true); setTrial(undefined);
    try { setTrial(await api.tryHook(hook)); } catch (e) { setTrial(errorMessage(e)); }
    finally { setRunning(false); }
  }
  return <li className="hook-card" data-off={!hook.enabled || undefined}>
    <div className="hook-line">
      <Select label={`${name} event`} value={hook.event} options={EVENTS} align="start" onChange={value => quietly({ event: value })} />
      {hook.event !== 'run_finished' && <><span className="hook-word">named</span>
        <TextField label={`${name} tool`} mono value={hook.matcher} placeholder="workspace_*" maxLength={200} onCommit={value => onChange({ matcher: value || '*' })} /></>}
      <span className="hook-end"><Switch label={`${name} on`} checked={hook.enabled} onChange={enabled => quietly({ enabled })} /></span>
    </div>
    <TextArea label={`${name} command`} mono rows={2} value={hook.command} placeholder="./scripts/check.sh" maxLength={8192}
      onCommit={command => { if (!command.trim()) throw new Error('Write a command, or remove the hook.'); setTrial(undefined); return onChange({ command }); }} />
    <div className="hook-line hook-foot">
      <span className="hook-hint">{event.hint}</span>
      <span className="hook-end"><span className="hook-word">Stop after</span>
        <NumberField label={`${name} timeout`} value={hook.timeoutSecs} min={1} max={600} unit="s" onCommit={timeoutSecs => onChange({ timeoutSecs })} />
        <button type="button" className="secondary" disabled={running || off || !hook.command.trim()} aria-label={`Try ${name.toLowerCase()}`} onClick={() => void tryIt()}><Play size={12} aria-hidden="true" /> {running ? 'Running…' : 'Try it'}</button>
        <button type="button" className="icon-button" aria-label={`Remove ${name.toLowerCase()}`} title="Remove" onClick={onRemove}><Trash2 size={14} /></button></span>
    </div>
    {trial && <Result trial={trial} event={hook.event} />}
  </li>;
}

/** What it would have meant in a real run. */
function Result({ trial, event }: { trial: Trial | string; event: Hook['event'] }) {
  if (typeof trial === 'string') return <p className="hook-result" role="status" data-tone="bad">{trial}</p>;
  const { code, stdout, stderr, millis } = trial;
  const blocks = event === 'pre_tool_use' && code === 2;
  const meaning = blocks ? 'It would stop the call.' : code ? 'It would be reported as failed, and the run goes on.'
    : event === 'post_tool_use' ? (stdout ? 'The model would read this with the result.' : 'It adds nothing to the result.')
    : event === 'pre_tool_use' ? 'The call would go ahead.' : 'It finished.';
  const text = blocks || code ? stderr || stdout : stdout;
  return <div className="hook-result" role="status" data-tone={blocks ? 'stop' : code ? 'bad' : 'good'}>
    <p><strong>{meaning}</strong> Exit code {code}, {millis < 1000 ? `${millis} ms` : `${(millis / 1000).toFixed(1)} s`}, with an example call.</p>
    {text && <pre>{text}</pre>}
    <details><summary>What the hook reads</summary><pre>{JSON.stringify(trial.input, null, 2)}</pre></details>
  </div>;
}
