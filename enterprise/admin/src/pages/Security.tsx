import { useState } from 'react';
import { count, message, query, useCan, useLoad, useSession, when, words } from '../../../../src/enterprise/api';
import { DayChart, Ranking } from '../../../../src/enterprise/charts';
import { PersonPicker, type Page } from '../../../../src/enterprise/People';
import { Badge, DataTable, FormDialog, Load, Modal, PageHead, Pager, Panel, Problem, Stat, type Tone } from '../../../../src/enterprise/ui';
import { Pick, RangeFields, useRange } from './filters';

interface Answer {
  days: number; blocked: number; dlp: number; protectedFiles: number; unapprovedAi: number; violations: number;
  trend: { date: string; policy: number; dlp: number; files: number }[]; topRules: { rule: string; count: number }[]; openIncidents: Record<string, number>;
  auditSync: { devices: number; silentDevices: number; oldestContact: string | null; waitingEvents: number }; lastCheckpoint: { seq: number; signedAt: string } | null;
}

export function DataProtection() {
  const can = useCan();
  const { go } = useSession();
  const [days, setDays] = useState('30');
  const answer = useLoad<Answer>(`/v1/security?days=${days}`);
  return (
    <>
      <PageHead title="Data Protection" note="What the policies stopped. The rules themselves are part of each policy, under Data protection.">
        {can('policies.read') && <button type="button" className="secondary" onClick={() => go!('/policies')}>Open policies</button>}
      </PageHead>
      <div className="ent-filters"><Pick label="Period" value={days} onChange={setDays} options={[['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']].map(([value, label]) => ({ value, label }))} /></div>
      <Load from={answer}>{data => (
        <>
          <div className="ent-stats">
            <Stat label="Blocked requests" value={count(data.blocked)} />
            <Stat label="Sensitive content" value={count(data.dlp)} note="Blocked, redacted or held back" />
            <Stat label="Protected files" value={count(data.protectedFiles)} note="Attempts to open them" />
            <Stat label="Unapproved AI" value={count(data.unapprovedAi)} note="Providers, models or agents" />
            <Stat label="Open incidents" value={count(Object.values(data.openIncidents).reduce((sum, n) => sum + n, 0))} onOpen={() => go!('/security-incidents')} />
          </div>
          <Panel><DayChart title="Violations per day" dates={data.trend.map(day => day.date)} format={count} empty="Nothing was blocked in this period."
            series={[{ name: 'Policy', value: index => data.trend[index].policy }, { name: 'Sensitive content', value: index => data.trend[index].dlp }, { name: 'Protected files', value: index => data.trend[index].files }]} /></Panel>
          <div className="console-columns">
            <Panel title="Rules that applied most"><Ranking label="Rules" rows={data.topRules.map(item => ({ name: item.rule, value: item.count }))} format={count} empty="No rule applied." /></Panel>
            <Panel title="Audit synchronization" note="Devices store events while they are offline.">
              <dl className="ent-pairs">
                <dt>Active devices</dt><dd>{count(data.auditSync.devices)}</dd>
                <dt>No contact for 3 days</dt><dd>{data.auditSync.silentDevices ? <Badge tone="warn">{data.auditSync.silentDevices}</Badge> : 'None'}</dd>
                <dt>Events on devices</dt><dd>{count(data.auditSync.waitingEvents)} at the last contact</dd>
                <dt>Last signed checkpoint</dt><dd>{data.lastCheckpoint ? `Event ${data.lastCheckpoint.seq}, ${when(data.lastCheckpoint.signedAt)}` : 'None yet'}</dd>
              </dl>
            </Panel>
          </div>
        </>
      )}</Load>
    </>
  );
}

// --- Incidents -------------------------------------------------------------

interface Incident {
  id: string; kind: string; severity: string; title: string; status: string; occurrences: number; userEmail: string | null; deviceName: string | null;
  assigneeId: string | null; assigneeEmail: string | null; resolution: string | null; createdAt: string; updatedAt: string; resolvedAt: string | null;
}
const SEVERITY: Record<string, Tone> = { critical: 'bad', high: 'bad', medium: 'warn', low: 'plain' };
const option = (value: string) => ({ value, label: words(value) });
const SIZE = 25;

export function Incidents() {
  const [filter, setFilter] = useState({ status: '', severity: '', offset: 0 });
  const [open, setOpen] = useState<Incident | null>(null);
  const list = useLoad<Page<Incident>>(`/v1/incidents${query({ ...filter, limit: SIZE })}`);
  return (
    <>
      <PageHead title="Security Incidents" note="LM Code opens an incident when related events pass a threshold. After it is resolved, a new event opens a new one." />
      <div className="ent-filters">
        <Pick label="Status" all="Every status" value={filter.status} options={['open', 'acknowledged', 'resolved'].map(option)} onChange={status => setFilter({ ...filter, status, offset: 0 })} />
        <Pick label="Severity" all="Every severity" value={filter.severity} options={['critical', 'high', 'medium', 'low'].map(option)} onChange={severity => setFilter({ ...filter, severity, offset: 0 })} />
      </div>
      <Panel><Load from={list}>{data => (
        <>
          <DataTable label="Incidents" paged={false} rows={data.items} rowKey={row => row.id} empty="No incident matches." onOpen={setOpen} columns={[
            { label: 'Incident', cell: row => row.title },
            { label: 'Severity', cell: row => <Badge tone={SEVERITY[row.severity]}>{words(row.severity)}</Badge> },
            { label: 'Status', cell: row => words(row.status) },
            { label: 'User', cell: row => <>{row.userEmail ?? 'Unknown'}{row.deviceName && <small>{row.deviceName}</small>}</> },
            { label: 'Events', cell: row => count(row.occurrences), numeric: true },
            { label: 'Assigned to', cell: row => row.assigneeEmail ?? 'Nobody' },
            { label: 'Last event', cell: row => when(row.updatedAt) },
          ]} />
          <Pager offset={filter.offset} size={SIZE} total={data.total} onOffset={offset => setFilter({ ...filter, offset })} />
        </>
      )}</Load></Panel>
      {open && <IncidentDetail incident={open} onClose={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}

function IncidentDetail({ incident, onClose }: { incident: Incident; onClose: () => void }) {
  const can = useCan();
  const { request, me } = useSession();
  const notes = useLoad<{ change: string; note: string; authorEmail: string | null; createdAt: string }[]>(`/v1/incidents/${incident.id}`);
  const [assign, setAssign] = useState(false);
  const [status, setStatus] = useState<'acknowledged' | 'resolved' | null>(null);
  const [error, setError] = useState('');
  const change = async (body: object) => { await request('PATCH', `/v1/incidents/${incident.id}`, body); onClose(); };
  const manage = can('incidents.manage');
  return (
    <Modal title={incident.title} wide onClose={onClose}>
      <dl className="ent-pairs">
        <dt>Status</dt><dd>{words(incident.status)} <Badge tone={SEVERITY[incident.severity]}>{words(incident.severity)}</Badge></dd>
        <dt>User and device</dt><dd>{incident.userEmail ?? 'Unknown'}{incident.deviceName && `, ${incident.deviceName}`}</dd>
        <dt>Events</dt><dd>{count(incident.occurrences)}, from {when(incident.createdAt)} to {when(incident.updatedAt)}</dd>
        <dt>Assigned to</dt><dd>{incident.assigneeEmail ?? 'Nobody'}</dd>
        {incident.resolution && <><dt>Resolution</dt><dd>{incident.resolution}</dd></>}
      </dl>
      <Panel title="History"><Load from={notes}>{rows => <ul className="ent-list">
        {rows.map((row, index) => <li key={index}><span>{words(row.change)}{row.note && `: ${row.note}`}</span><small>{row.authorEmail ?? 'System'}, {when(row.createdAt)}</small></li>)}
        {rows.length === 0 && <li>Nobody has worked on this incident yet.</li>}
      </ul>}</Load></Panel>
      {error && <Problem text={error} />}
      <div className="ent-modal-actions">
        {manage && incident.assigneeId !== me?.user.id && <button type="button" className="secondary" onClick={() => change({ assigneeId: me!.user.id, note: '' }).catch(e => setError(message(e)))}>Assign to me</button>}
        {manage && <button type="button" className="secondary" onClick={() => setAssign(true)}>Assign…</button>}
        {manage && incident.status === 'open' && <button type="button" className="secondary" onClick={() => setStatus('acknowledged')}>Acknowledge</button>}
        {manage && incident.status !== 'resolved' && <button type="button" className="primary" onClick={() => setStatus('resolved')}>Resolve</button>}
        <button type="button" className="secondary" onClick={onClose}>Close</button>
      </div>
      {assign && <PersonPicker title="Assign incident" onClose={() => setAssign(false)} onPick={person => change({ assigneeId: person.id, note: '' })} />}
      {status && <FormDialog title={status === 'resolved' ? 'Resolve incident' : 'Acknowledge incident'} submit="Save" onClose={() => setStatus(null)}
        fields={[{ name: 'note', label: status === 'resolved' ? 'How was it resolved?' : 'Note', type: 'area', required: status === 'resolved' }]} onSubmit={values => change({ status, note: values.note })} />}
    </Modal>
  );
}

// --- Audit log -------------------------------------------------------------

interface Event {
  seq: number; id: string; occurredAt: string; receivedAt: string; source: string; userEmail: string | null; deviceName: string | null; projectId: string | null; category: string; action: string;
  outcome: string; execution: string | null; target: string | null; policyId: string | null; policyVersion: number | null; correlationId: string | null; metadata: Record<string, unknown>; hash: string;
}
const CATEGORIES = ['authentication', 'membership', 'device', 'modelUsage', 'toolExecution', 'permission', 'policyChange', 'policyViolation', 'dlp', 'fileAccess', 'connector', 'administration', 'dataExport', 'scheduledTask', 'budget', 'knowledge', 'resource', 'collaboration', 'gateway'].map(value => ({ value, label: value === 'dlp' ? 'Sensitive content' : words(value) }));

export function AuditLogs() {
  const can = useCan();
  const { request } = useSession();
  const { range, setRange, params } = useRange(7);
  const [filter, setFilter] = useState({ category: '', outcome: '', search: '', correlationId: '' });
  const [older, setOlder] = useState<number[]>([]);
  const [open, setOpen] = useState<Event | null>(null);
  const [check, setCheck] = useState('');
  const shared = { ...params, ...filter };
  const list = useLoad<{ events: Event[]; nextBefore: number | null }>(`/v1/audit${query({ ...shared, before: older[older.length - 1], limit: 50 })}`);
  const set = (change: Partial<typeof filter>) => { setFilter({ ...filter, ...change }); setOlder([]); };
  const verify = async () => {
    setCheck('Checking…');
    try {
      const result = await request<{ ok: boolean; checked: number; brokenAt: number | null; checkpoints: number }>('GET', '/v1/audit/verify');
      setCheck(result.ok ? `The log is intact. ${count(result.checked)} events match their hashes and ${count(result.checkpoints)} signed checkpoints.` : `The log was changed. The first event that does not match is number ${result.brokenAt}.`);
    } catch (e) { setCheck(message(e)); }
  };
  return (
    <>
      <PageHead title="Audit Logs" note="Events cannot be edited. They contain no prompts, code or secrets.">
        <button type="button" className="secondary" onClick={() => void verify()}>Check integrity</button>
        {can('audit.export') && <a className="secondary" href={`/v1/audit/export${query({ ...shared, format: 'csv' })}`} download>Export CSV</a>}
        {can('audit.export') && <a className="secondary" href={`/v1/audit/export${query({ ...shared, format: 'json' })}`} download>Export JSON</a>}
      </PageHead>
      {check && <p role="status" className="ent-note">{check}</p>}
      <div className="ent-filters">
        <RangeFields range={range} onChange={next => { setRange(next); setOlder([]); }} />
        <Pick label="Category" all="Every category" value={filter.category} options={CATEGORIES} onChange={category => set({ category })} />
        <Pick label="Outcome" all="Every outcome" value={filter.outcome} options={['allowed', 'asked', 'denied', 'redacted'].map(option)} onChange={outcome => set({ outcome })} />
        <label>Search<input type="search" placeholder="Action, target or user" value={filter.search} onChange={event => set({ search: event.target.value })} /></label>
        {filter.correlationId && <button type="button" className="secondary" onClick={() => set({ correlationId: '' })}>Show all, not only related events</button>}
      </div>
      <Panel><Load from={list}>{data => (
        <>
          <DataTable label="Events" paged={false} rows={data.events} rowKey={row => row.seq} empty="No event matches." onOpen={setOpen} columns={[
            { label: 'Time', cell: row => when(row.occurredAt) },
            { label: 'Action', cell: row => <>{row.action}<small>{words(row.category)}</small></> },
            { label: 'Outcome', cell: row => <><Badge tone={row.outcome === 'denied' ? 'bad' : row.outcome === 'redacted' || row.outcome === 'asked' ? 'warn' : 'plain'}>{row.outcome === 'none' ? 'Recorded' : words(row.outcome)}</Badge>{row.execution === 'failed' && <small>Failed</small>}</> },
            { label: 'User', cell: row => <>{row.userEmail ?? 'System'}{row.deviceName && <small>{row.deviceName}</small>}</> },
            { label: 'Target', cell: row => row.target ?? '' },
          ]} />
          <nav className="ent-pager" aria-label="Pages">
            <button type="button" className="secondary" disabled={!older.length} onClick={() => setOlder(older.slice(0, -1))}>Newer</button>
            <button type="button" className="secondary" disabled={!data.nextBefore} onClick={() => setOlder([...older, data.nextBefore!])}>Older</button>
          </nav>
        </>
      )}</Load></Panel>
      {open && (
        <Modal title={open.action} wide onClose={() => setOpen(null)}>
          <dl className="ent-pairs">
            <dt>Event</dt><dd>{open.seq} · {open.id}</dd>
            <dt>Happened</dt><dd>{when(open.occurredAt)}</dd>
            <dt>Received</dt><dd>{when(open.receivedAt)} from {open.source === 'device' ? 'the device' : open.source}</dd>
            <dt>Outcome</dt><dd>{words(open.outcome)}{open.execution && `, ${words(open.execution)}`}</dd>
            <dt>User and device</dt><dd>{open.userEmail ?? 'System'}{open.deviceName && `, ${open.deviceName}`}</dd>
            {open.target && <><dt>Target</dt><dd>{open.target}</dd></>}
            {open.policyId && <><dt>Policy</dt><dd>{open.policyId}, version {open.policyVersion}</dd></>}
            <dt>Hash</dt><dd>{open.hash}</dd>
          </dl>
          <pre className="ent-pre" tabIndex={0}>{JSON.stringify(open.metadata, null, 2)}</pre>
          <div className="ent-modal-actions">
            {open.correlationId && <button type="button" className="secondary" onClick={() => { set({ correlationId: open.correlationId! }); setOpen(null); }}>Show related events</button>}
            <button type="button" className="secondary" onClick={() => setOpen(null)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}
