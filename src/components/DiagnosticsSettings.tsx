import { save } from '@tauri-apps/plugin-dialog';
import { ChevronRight, Copy, FileDown, FolderOpen, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { SessionRun } from '../hooks/useSessionRuns';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatBytes } from '../lib/formatBytes';
import { formatRelativeTime } from '../lib/relativeTime';
import { historyTitle } from '../lib/threadTitle';
import type { AppProcess, AppResources, Bootstrap, FailedResponse, RuntimeDiagnostics } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { HistoryChart, niceCeiling } from './HistoryChart';
import type { Page } from './Sidebar';
import { TelemetrySettings } from './TelemetrySettings';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice } from './ui/Fields';
import { Popover } from './ui/Popover';
import './DiagnosticsSettings.css';

const EVERY = 3000;
const percent = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)} %`;
const cpuTop = (highest: number) => Math.max(10, niceCeiling(highest));
/** Memory in steps people know: 256 MB, 512 MB, 1 GB. */
const memoryTop = (highest: number) => { let top = 256 * 1024 ** 2; while (top < highest) top *= 2; return top; };
const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;

export function DiagnosticsSettings({ data, sessionRuns, onOpenRun, providerHub, onNavigate }: {
  data: Bootstrap; sessionRuns?: Record<string, SessionRun>; onOpenRun?: (id: string) => void; providerHub: ProviderHub; onNavigate: (page: Page) => void;
}) {
  const statuses = providerHub.snapshot?.statuses ?? [];
  const connected = statuses.filter(status => status.connected), broken = statuses.filter(status => status.enabled && status.error);
  const providers = data.providers.filter(provider => provider.apiFormat !== 'chatgpt-subscription' && provider.apiFormat !== 'grok-subscription');
  const verified = providers.filter(provider => provider.verified);
  const busy = data.conversations.flatMap(thread => {
    const run = sessionRuns?.[thread.id];
    if (!run || (!run.generating && !run.approvals.length && !run.followUps.length)) return [];
    const state = run.approvals.length ? 'Waits for you' : run.activity?.state === 'queued' ? 'Waits for a free slot' : run.generating ? 'Working' : run.queuePaused ? 'Its queue is paused' : 'Has messages in line';
    return [{ thread, text: run.followUps.length ? `${state} · ${count(run.followUps.length, 'message')} in line` : state }];
  });
  const notes = [`Agents: ${statuses.map(status => `${status.driver} ${status.connected ? 'connected' : status.installed ? 'not signed in' : 'not installed'}`).join(', ') || 'none'}`,
    `API providers: ${verified.length} of ${providers.length} verified`, `Threads: ${data.conversations.length}, ${busy.length} busy`, ...broken.map(status => `${status.driver}: ${status.error}`)];
  if (!nativeAvailable) return <SettingsPage title="Diagnostics"><SettingsEmpty title="Diagnostics need the desktop app" /></SettingsPage>;
  return <SettingsPage title="Diagnostics" description="What LM Code is doing on this computer, and what went wrong lately." actions={<ReportButton notes={notes} />}>
    <Resources />
    {busy.length > 0 && <SettingsSection title="Busy threads">
      {busy.map(({ thread, text }) => <button key={thread.id} type="button" className="preference-row preference-nav" onClick={() => onOpenRun?.(thread.id)}>
        <span className="preference-copy"><span className="preference-title">{historyTitle(thread.title)}</span><span className="preference-desc">{text}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>)}
    </SettingsSection>}
    <Failures onOpen={onOpenRun} />
    <SettingsSection title="Connections">
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('harnesses')}>
        <span className="preference-copy"><span className="preference-title">Connected agents</span><span className="preference-desc">{connected.length ? `${connected.length} ready` : 'None ready'}{broken.length ? ` · ${count(broken.length, 'problem')}` : ''}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
      {broken.map(status => <SettingsRow key={status.instanceId} title={status.displayName} description={<span className="diag-problem">{status.error}</span>} />)}
      <button type="button" className="preference-row preference-nav" onClick={() => onNavigate('api-providers')}>
        <span className="preference-copy"><span className="preference-title">API providers</span><span className="preference-desc">{providers.length ? `${verified.length} of ${providers.length} verified` : 'None added'}</span></span>
        <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>
    </SettingsSection>
    <TelemetrySettings />
    <Log />
  </SettingsPage>;
}

/* Processor and memory ---------------------------------------------------- */

function Resources() {
  const [found, setFound] = useState<AppResources>();
  const [metrics, setMetrics] = useState<RuntimeDiagnostics>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setFound(await api.appResources()); setError(''); } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // The next look starts after the last one ended, never on top of it.
    const again = async () => { if (!document.hidden) await load(); if (!stopped) timer = setTimeout(again, EVERY); };
    void again();
    void api.runtimeDiagnostics().then(value => { if (!stopped) setMetrics(value); }, () => {});
    return () => { stopped = true; clearTimeout(timer); };
  }, [load]);
  const cpu = useMemo(() => found?.history.map(sample => ({ at: sample.at, value: sample.cpu / Math.max(1, found.cores) })) ?? [], [found]);
  const memory = useMemo(() => found?.history.map(sample => ({ at: sample.at, value: sample.memory })) ?? [], [found]);
  const minutes = found && found.history.length > 1 ? Math.max(1, Math.round((found.history[found.history.length - 1].at - found.history[0].at) / 60_000)) : 0;
  return <>
    <SettingsSection title="Resources" description={found && minutes ? `LM Code and everything it started, over the last ${minutes === 1 ? 'minute' : `${Math.min(60, minutes)} minutes`}.` : 'LM Code and everything it started.'}>
      {error ? <p className="settings-section-error" role="alert">{error}</p> : <div className="diag-charts">
        <HistoryChart label="Processor" points={cpu} format={percent} ceiling={cpuTop} />
        <HistoryChart label="Memory" points={memory} format={formatBytes} ceiling={memoryTop} />
      </div>}
      {metrics && <dl className="diag-facts">
        <div><dt>First words of an answer</dt><dd>{metrics.firstTokenMs == null ? 'No answers today' : `${(metrics.firstTokenMs / 1000).toFixed(1)} s on average today`}</dd></div>
        <div><dt>Failed tool calls today</dt><dd>{metrics.failedTools}</dd></div>
        <div><dt>Database</dt><dd>{formatBytes(metrics.databaseBytes)}</dd></div>
      </dl>}
    </SettingsSection>
    {found && <Processes processes={found.processes} onChanged={load} />}
  </>;
}

interface Row extends AppProcess { title: string; parts?: number }
/** The web view is several processes that only make sense together. */
export function processRows(processes: AppProcess[]): Row[] {
  const rows: Row[] = [];
  let view: Row | undefined;
  for (const process of processes) {
    if (process.kind === 'view') {
      if (view) { view.cpu += process.cpu; view.memory += process.memory; view.parts!++; }
      else rows.push(view = { ...process, level: 1, title: 'Window contents', command: '', parts: 1 });
    } else rows.push({ ...process, title: process.kind === 'app' ? 'LM Code' : process.name, command: process.kind === 'app' ? '' : process.command });
  }
  return rows;
}

function Processes({ processes, onChanged }: { processes: AppProcess[]; onChanged: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [asked, setAsked] = useState<Record<string, boolean>>({});
  const rows = useMemo(() => processRows(processes), [processes]);
  async function stop(row: Row) {
    const key = `${row.pid}-${row.started}`;
    setError('');
    // Asking nicely comes first. A second click ends it.
    try { await api.stopAppProcess(row.pid, row.started, Boolean(asked[key])); setAsked({ ...asked, [key]: true }); }
    catch (e) { setError(errorMessage(e)); }
    setTimeout(() => void onChanged(), 400);
  }
  return <SettingsSection title="Processes" description="Agents, terminals, servers and tools that LM Code started. Stopping one also stops what it started itself.">
    {error && <p className="settings-section-error" role="alert">{error}</p>}
    <div className="diag-table-scroll"><table className="diag-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Processor</th><th scope="col">Memory</th><th scope="col">Running for</th><th scope="col"><span className="sr-only">Stop</span></th></tr></thead>
      <tbody>{rows.map(row => <tr key={`${row.pid}-${row.started}`}>
        <td style={{ paddingInlineStart: 18 + Math.min(row.level, 5) * 14 }}><span className="diag-name">{row.title}{row.parts && row.parts > 1 ? <small> {row.parts} parts</small> : null}</span>{row.command && row.command !== row.name && <code title={row.command}>{row.command}</code>}</td>
        <td>{percent(row.cpu)}</td><td>{formatBytes(row.memory)}</td><td>{runningFor(row.started)}</td>
        <td>{row.kind === 'child' && <ConfirmButton label="Stop" confirm={asked[`${row.pid}-${row.started}`] ? 'End it now' : 'Stop it'} onConfirm={() => void stop(row)} title={`Stop ${row.title}`} />}</td>
      </tr>)}</tbody>
    </table></div>
  </SettingsSection>;
}
function runningFor(started: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - started) / 60));
  return minutes < 1 ? 'moments' : minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 1440)} d`;
}

/* What went wrong --------------------------------------------------------- */

function Failures({ onOpen }: { onOpen?: (id: string) => void }) {
  const [found, setFound] = useState<FailedResponse[]>();
  const [all, setAll] = useState(false);
  useEffect(() => {
    let current = true;
    void api.failedResponses().then(list => { if (current) setFound(list); }, () => { if (current) setFound([]); });
    return () => { current = false; };
  }, []);
  if (!found) return null;
  return <SettingsSection title="Failed responses">
    {!found.length && <p className="settings-foot">Nothing failed lately.</p>}
    {found.slice(0, all ? undefined : 4).map(item => <button key={`${item.conversation}-${item.at}`} type="button" className="preference-row preference-nav" onClick={() => onOpen?.(item.conversation)}>
      <span className="preference-copy"><span className="preference-title-line"><span className="preference-title">{historyTitle(item.title)}</span><span className="preference-note">{formatRelativeTime(item.at)}{item.model ? ` · ${item.model}` : ''}</span></span>
        <span className="preference-desc diag-error">{item.error}</span></span>
      <ChevronRight size={16} className="preference-nav-chevron" aria-hidden="true" /></button>)}
    {found.length > 4 && !all && <button type="button" className="settings-more" onClick={() => setAll(true)}>Show {found.length - 4} more</button>}
  </SettingsSection>;
}

/* The log ----------------------------------------------------------------- */

export interface LogEntry { at: string; level: string; text: string }
/** Lines without a time belong to the entry above them. Newest first. */
export function readLog(text: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of text.split('\n')) {
    const found = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d+ (\w+)\s+(.*)$/.exec(line);
    if (found) entries.push({ at: found[1], level: found[2], text: found[3] });
    else if (entries.length && line.trim()) entries[entries.length - 1].text += `\n${line.replace(/^ {4}/, '')}`;
  }
  return entries.reverse();
}

function Log() {
  const [text, setText] = useState<string>();
  const [only, setOnly] = useState<'all' | 'errors'>('all');
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { setText((await api.appLog()).text); setNote(''); } catch (e) { setNote(errorMessage(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const entries = useMemo(() => readLog(text ?? ''), [text]);
  const words = query.trim().toLowerCase();
  const shown = entries.filter(entry => (only === 'all' || entry.level === 'ERROR') && (!words || entry.text.toLowerCase().includes(words))).slice(0, 300);
  return <SettingsSection title="Log" description="Keys and passwords are left out before anything is written."
    action={<span className="settings-pair">
      <button type="button" className="secondary icon-only" aria-label="Copy the shown entries" title="Copy" disabled={!shown.length}
        onClick={() => void navigator.clipboard?.writeText(shown.map(entry => `${entry.at} ${entry.level} ${entry.text}`).join('\n')).then(() => setNote('Copied.'), () => setNote('Could not copy.'))}><Copy size={14} /></button>
      <button type="button" className="secondary icon-only" aria-label="Show log files" title="Show files" onClick={() => void api.openAppFolder('logs').catch(e => setNote(errorMessage(e)))}><FolderOpen size={14} /></button>
      <button type="button" className="secondary icon-only" aria-label="Refresh the log" title="Refresh" disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'spinning' : undefined} /></button></span>}>
    <div className="diag-log-bar">
      <Choice label="Entries" value={only} options={[{ value: 'all', label: 'Everything' }, { value: 'errors', label: 'Problems' }]} onChange={setOnly} />
      <label><Search size={13} aria-hidden="true" /><input type="search" aria-label="Find in the log" placeholder="Find" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {note && <span role="status">{note}</span>}
    </div>
    <ol className="diag-log" aria-label="Log entries" tabIndex={0}>
      {shown.map((entry, index) => <li key={`${entry.at}-${index}`} data-level={entry.level}><time>{entry.at.slice(5)}</time><span>{entry.text}</span></li>)}
      {text !== undefined && !shown.length && <li className="is-empty">{entries.length ? 'Nothing matches.' : 'The log is empty.'}</li>}
    </ol>
  </SettingsSection>;
}

/* A report to send -------------------------------------------------------- */

function ReportButton({ notes }: { notes: string[] }) {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState(true);
  const [failures, setFailures] = useState(true);
  const [status, setStatus] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  async function write() {
    try {
      const path = await save({ title: 'Save the report', defaultPath: `lm-code-report-${new Date().toISOString().slice(0, 10)}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (!path) return;
      await api.saveDiagnosticReport(path, { log, failures, notes });
      setStatus('Saved.');
      setOpen(false);
    } catch (e) { setStatus(errorMessage(e)); }
  }
  return <>
    {status && !open && <span className="diag-saved" role="status">{status}</span>}
    <button ref={button} type="button" className="secondary" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setStatus(''); setOpen(!open); }}><FileDown size={14} aria-hidden="true" /> Save report…</button>
    <Popover open={open} onClose={() => setOpen(false)} anchor={button} align="end" role="dialog" label="Save a report" className="diag-report">
      <strong>A report about a problem</strong>
      <p>A text file you can read before you send it to anyone. It holds versions and running processes, no messages, thread names or keys.</p>
      <label><input type="checkbox" checked={failures} onChange={event => setFailures(event.target.checked)} /> Errors of failed responses</label>
      <label><input type="checkbox" checked={log} onChange={event => setLog(event.target.checked)} /> The end of the log</label>
      {status && <p role="alert">{status}</p>}
      <button type="button" className="primary" onClick={() => void write()}>Save…</button>
    </Popover>
  </>;
}
