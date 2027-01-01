import { CircleAlert, Plus, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ExecutionConfig, ExecutionPolicy } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import type { Page } from './Sidebar';
import { Choice, NumberField, OptionalNumber, Switch, TextField } from './ui/Fields';
import { FolderField } from './ui/FolderField';
import './ExecutionSettings.css';

type PathKey = 'bashPath' | 'pythonPath' | 'nodePath' | 'powershellPath';
type Kind = 'bash' | 'python';
const usual: Record<Kind, ExecutionPolicy> = {
  bash: { enabled: true, timeoutSeconds: 600, workingDirectory: '', environment: {}, alwaysAsk: false },
  python: { enabled: true, timeoutSeconds: 60, workingDirectory: '', environment: {}, alwaysAsk: false },
};
const windows = typeof navigator !== 'undefined' && /win/i.test(navigator.platform);
/** Only Linux can limit the memory of one process. */
const memoryLimits = !windows && !(typeof navigator !== 'undefined' && /mac/i.test(navigator.platform));
const PROGRAMS: { key: PathKey; name: string; text: string }[] = [
  { key: 'bashPath', name: 'Shell', text: 'Runs commands.' }, { key: 'pythonPath', name: 'Python', text: 'Runs Python code and scripts.' },
  { key: 'nodePath', name: 'Node.js', text: 'Runs JavaScript, and the browser engine.' }, { key: 'powershellPath', name: 'PowerShell', text: 'Runs PowerShell code.' },
];
/** `Python 3.14.1` and `GNU bash, version 5.3.3(1)-release` as numbers only. */
export const version = (said: string) => /\d+\.\d+(?:\.\d+)?/.exec(said)?.[0] ?? said.split('\n')[0].slice(0, 40);

export function ExecutionSettings({ onNavigate }: { onNavigate?: (page: Page) => void }) {
  const [config, setConfig] = useState<ExecutionConfig>();
  const [found, setFound] = useState<Partial<Record<PathKey, { version?: string; problem?: string }>>>({});
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const latest = useRef<ExecutionConfig>(undefined);
  latest.current = config;
  const look = useCallback(async (next: ExecutionConfig, keys: PathKey[]) => {
    await Promise.all(keys.map(async key => {
      const path = next[key];
      if (!path) { setFound(old => ({ ...old, [key]: {} })); return; }
      try { const said = await api.testInterpreter(path); setFound(old => ({ ...old, [key]: { version: version(said) } })); }
      catch (e) { setFound(old => ({ ...old, [key]: { problem: errorMessage(e) } })); }
    }));
  }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.getExecutionConfig().then(value => { if (current) { setConfig(value); void look(value, PROGRAMS.map(item => item.key)); } }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, [look]);

  async function save(values: Partial<ExecutionConfig>) {
    if (!latest.current) return;
    const before = latest.current, next = { ...before, ...values };
    latest.current = next;
    setConfig(next); setError(''); setNote('');
    try { await api.saveExecutionConfig(next); }
    catch (e) { latest.current = before; setConfig(before); setError(errorMessage(e)); throw e; }
    await look(next, PROGRAMS.map(item => item.key).filter(key => next[key] !== before[key]));
  }
  const quietly = (task: Promise<void>) => void task.catch(() => {});
  // Settings from another computer may hold a limit this one cannot keep.
  const policy = (kind: Kind): ExecutionPolicy => ({ ...usual[kind], ...config?.[kind], ...(!memoryLimits && { memoryLimitMib: null }) });
  const change = (kind: Kind, values: Partial<ExecutionPolicy>) => save({ [kind]: { ...policy(kind), ...values } });
  async function detect() {
    setError(''); setNote('');
    try {
      const here = await api.detectInterpreters();
      const missing = PROGRAMS.filter(({ key }) => here[key] && (!config?.[key] || found[key]?.problem));
      if (missing.length) await save(Object.fromEntries(missing.map(({ key }) => [key, here[key]])));
      setNote(missing.length ? `Found ${missing.map(item => item.name).join(', ')}.` : 'Everything on this computer is already set.');
    } catch (e) { setError(errorMessage(e)); }
  }
  const locked = !config;

  const limits = (kind: Kind, most: number, name: string) => {
    const rule = policy(kind);
    return <>
      <SettingsRow title="Ask every time" description="Also in full access." control={id => <Switch id={id} label={`Ask every time for ${name}`} checked={rule.alwaysAsk} disabled={locked || !rule.enabled} onChange={alwaysAsk => quietly(change(kind, { alwaysAsk }))} />} />
      <SettingsRow title="Stop after" description={kind === 'bash' ? 'For commands in the background. One the model waits for stops after five minutes.' : 'The model can ask for less.'}
        control={<NumberField label={`Stop ${name} after`} value={rule.timeoutSeconds} min={1} max={most} step={kind === 'bash' ? 60 : 5} unit="s" disabled={locked} onCommit={timeoutSeconds => quietly(change(kind, { timeoutSeconds }))} />} />
      {memoryLimits && <SettingsRow title="Memory limit" description="For each process. One that needs more is stopped."
        control={id => <OptionalNumber id={id} label={`Memory limit for ${name}`} numberLabel={`Memory for ${name}`} value={rule.memoryLimitMib ?? null} first={4096} min={64} max={65536} unit="MB" disabled={locked} onChange={memoryLimitMib => quietly(change(kind, { memoryLimitMib }))} />} />}
      <SettingsRow title="Starts in" control={id => <TextField id={id} label={`Folder ${name} starts in`} mono wide value={rule.workingDirectory} placeholder="The project folder" disabled={locked} onCommit={workingDirectory => change(kind, { workingDirectory })} />} />
    </>;
  };

  return <SettingsPage title="Code execution" description="How API models run commands and code. Connected agents use programs and limits of their own.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    <SettingsSection title="Programs" description="What is used on this computer." action={<button type="button" className="secondary" disabled={locked} onClick={() => void detect()}><Search size={13} aria-hidden="true" /> Find them</button>}>
      {PROGRAMS.filter(item => item.key !== 'powershellPath' || windows || config?.powershellPath).map(({ key, name, text }) => <SettingsRow key={key} title={name}
        note={found[key]?.version ?? (found[key]?.problem ? <span className="program-broken"><CircleAlert size={12} aria-hidden="true" /> Does not start</span> : undefined)} description={found[key]?.problem ?? text}
        control={id => <FolderField id={id} file title={`Choose ${name}`} label={name} value={config?.[key] ?? ''} placeholder="Not on this computer" disabled={locked} onCommit={path => save({ [key]: path })} />} />)}
      {note && <p className="settings-foot" role="status">{note}</p>}
    </SettingsSection>

    <SettingsSection title="Commands">
      <SettingsRow title="Let models run commands" description={<>They run as you, with your files and your network. Turn them on for a thread under {onNavigate ? <button type="button" className="text-button" onClick={() => onNavigate('tools')}>Tools and permissions</button> : 'Tools and permissions'}.</>}
        control={id => <Switch id={id} label="Let models run commands" checked={policy('bash').enabled} disabled={locked} onChange={enabled => quietly(change('bash', { enabled }))} />} />
      {limits('bash', 3600, 'commands')}
    </SettingsSection>

    <SettingsSection title="Python code">
      <SettingsRow title="Let models run Python" description="Short programs, for example to work with data or make a chart."
        control={id => <Switch id={id} label="Let models run Python" checked={policy('python').enabled} disabled={locked} onChange={enabled => quietly(change('python', { enabled }))} />} />
      <SettingsRow title="Virtual environment" description="Its packages are used. Nothing is installed."
        control={id => <FolderField id={id} title="Choose a virtual environment" label="Virtual environment" value={config?.pythonVenv ?? ''} placeholder="None" disabled={locked} onCommit={pythonVenv => save({ pythonVenv })} />} />
      {limits('python', 90, 'Python')}
    </SettingsSection>

    <Variables bash={policy('bash').environment} python={policy('python').environment} disabled={locked}
      onSave={(bash, python) => save({ bash: { ...policy('bash'), environment: bash }, python: { ...policy('python'), environment: python } })} />
  </SettingsPage>;
}

type For = 'both' | Kind;
interface Variable { key: number; name: string; value: string; for: For }
let keys = 0;
type Values = Record<string, string>;
export function mergeVariables(bash: Values, python: Values): Omit<Variable, 'key'>[] {
  return [...new Set([...Object.keys(bash), ...Object.keys(python)])].sort().flatMap((name): Omit<Variable, 'key'>[] => (name in bash && name in python && bash[name] === python[name] ? [{ name, value: bash[name], for: 'both' }]
    : [...(name in bash ? [{ name, value: bash[name], for: 'bash' as const }] : []), ...(name in python ? [{ name, value: python[name], for: 'python' as const }] : [])]));
}
function Variables({ bash, python, disabled, onSave }: { bash: Values; python: Values; disabled: boolean; onSave: (bash: Values, python: Values) => Promise<void> }) {
  const [rows, setRows] = useState<Variable[]>([]);
  const written = useRef('');
  const incoming = JSON.stringify([bash, python]);
  // What was saved elsewhere replaces the list. What was just written here does not.
  useEffect(() => { if (incoming !== written.current) { written.current = incoming; setRows(mergeVariables(bash, python).map(row => ({ ...row, key: ++keys }))); } }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps
  async function change(next: Variable[]) {
    const before = rows;
    setRows(next);
    const ready = next.filter(row => row.name);
    const pick = (kind: Kind) => Object.fromEntries(ready.filter(row => row.for !== (kind === 'bash' ? 'python' : 'bash')).map(row => [row.name, row.value]));
    const values: [Values, Values] = [pick('bash'), pick('python')];
    const text = JSON.stringify(values);
    if (text === written.current) return;
    const old = written.current;
    written.current = text;
    try { await onSave(...values); } catch (e) { written.current = old; setRows(before); throw e; }
  }
  const patch = (key: number, values: Partial<Variable>) => change(rows.map(row => (row.key === key ? { ...row, ...values } : row)));
  const rename = (row: Variable, name: string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Use letters, digits and _, and start with a letter.');
    if (rows.some(other => other.key !== row.key && other.name === name && (other.for === row.for || other.for === 'both' || row.for === 'both'))) throw new Error('This name is already in the list.');
    return patch(row.key, { name });
  };
  return <SettingsSection title="Environment variables" description="Set for every command and program above. They are saved as plain text, so keep passwords out."
    action={<button type="button" className="secondary" disabled={disabled} onClick={() => setRows([...rows, { key: ++keys, name: '', value: '', for: 'both' }])}><Plus size={13} aria-hidden="true" /> Add variable</button>}>
    {rows.length ? <ul className="variable-list">{rows.map(row => <li key={row.key}>
      <TextField label="Name" mono value={row.name} placeholder="NAME" maxLength={128} disabled={disabled} onCommit={name => rename(row, name)} />
      <TextField label={`Value of ${row.name || 'the new variable'}`} mono value={row.value} placeholder="value" maxLength={8192} disabled={disabled} onCommit={value => patch(row.key, { value })} />
      <Choice label={`${row.name || 'New variable'} is for`} value={row.for} options={[{ value: 'both', label: 'Both' }, { value: 'bash', label: 'Commands' }, { value: 'python', label: 'Python' }]} disabled={disabled} onChange={target => void patch(row.key, { for: target }).catch(() => {})} />
      <button type="button" className="icon-button" aria-label={`Remove ${row.name || 'the new variable'}`} title="Remove" disabled={disabled} onClick={() => void change(rows.filter(other => other.key !== row.key)).catch(() => {})}><Trash2 size={14} /></button>
    </li>)}</ul> : <p className="settings-foot">None. Programs still get the usual ones, such as PATH and HOME.</p>}
  </SettingsSection>;
}
