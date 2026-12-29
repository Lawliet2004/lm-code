import { useState } from 'react';
import { count, money, query, useCan, useLoad, useSession, when, words } from '../../../../src/enterprise/api';
import { DayChart, Meter } from '../../../../src/enterprise/charts';
import type { Member, Page, Project, Team } from '../../../../src/enterprise/People';
import { Badge, Confirm, DataTable, FormDialog, Load, PageHead, Panel, Stat, Tabs, type Values } from '../../../../src/enterprise/ui';
import { Pick, RangeFields, useRange } from './filters';
import type { Budget } from './Overview';

interface Group {
  key: string | null; label: string | null; requests: number; failed: number; toolCalls: number; inputTokens: number | null; outputTokens: number | null; cachedTokens: number | null;
  reasoningTokens: number | null; pricedMicros: number | null; estimatedMicros: number | null; unpriced: number; unmeasured: number; users: number; projects: number; averageLatencyMs: number | null; p95LatencyMs: number | null;
}
const GROUPS = [['model', 'Model'], ['provider', 'Provider'], ['user', 'Member'], ['team', 'Team'], ['project', 'Project'], ['label', 'Cost label'], ['path', 'Feature'], ['day', 'Day'], ['month', 'Month']].map(([value, label]) => ({ value, label }));
const latency = (ms: number | null) => (ms === null ? 'Unknown' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
/** Both kinds of cost. Unknown is not zero. */
const cost = (row: Group) => (row.pricedMicros === null && row.estimatedMicros === null ? null : (row.pricedMicros ?? 0) + (row.estimatedMicros ?? 0));

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (const at = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`); at <= end && out.length < 370; at.setUTCDate(at.getUTCDate() + 1)) out.push(at.toISOString().slice(0, 10));
  return out;
}

export function Usage() {
  const can = useCan();
  const { range, setRange, params } = useRange(30);
  const [group, setGroup] = useState('model');
  const [filter, setFilter] = useState({ provider: '', teamId: '', projectId: '' });
  const shared = { ...params, ...filter };
  const total = useLoad<Group[]>(`/v1/usage${query({ ...shared, group: 'total' })}`);
  const daily = useLoad<Group[]>(`/v1/usage${query({ ...shared, group: 'day' })}`);
  const rows = useLoad<Group[]>(`/v1/usage${query({ ...shared, group })}`);
  const providers = useLoad<Group[]>(`/v1/usage${query({ ...params, group: 'provider' })}`);
  const teams = useLoad<Team[]>('/v1/teams');
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const all = total.data?.[0];
  const dates = range.from && range.to ? days(range.from, range.to) : [];
  const byDay = new Map((daily.data ?? []).map(row => [row.key, row]));
  return (
    <>
      <PageHead title="Usage Analytics" note={can('usage.read') ? 'All requests that devices and the gateway reported.' : 'Your own usage and the usage of teams you manage.'}>
        <a className="secondary" href={`/v1/usage/export${query({ ...shared, group, format: 'csv' })}`} download>Export CSV</a>
        <a className="secondary" href={`/v1/usage/export${query({ ...shared, group, format: 'json' })}`} download>Export JSON</a>
      </PageHead>
      <div className="ent-filters">
        <RangeFields range={range} onChange={setRange} />
        <Pick label="Provider" all="Every provider" value={filter.provider} options={(providers.data ?? []).filter(row => row.key).map(row => ({ value: row.key!, label: row.key! }))} onChange={provider => setFilter({ ...filter, provider })} />
        <Pick label="Team" all="Every team" value={filter.teamId} options={(teams.data ?? []).map(team => ({ value: team.id, label: team.name }))} onChange={teamId => setFilter({ ...filter, teamId })} />
        <Pick label="Project" all="Every project" value={filter.projectId} options={(projects.data ?? []).map(project => ({ value: project.id, label: project.name }))} onChange={projectId => setFilter({ ...filter, projectId })} />
      </div>
      <Load from={total}>{() => (
        <div className="ent-stats">
          <Stat label="Requests" value={count(all?.requests ?? 0)} note={all?.failed ? `${count(all.failed)} failed` : 'None failed'} />
          <Stat label="Cost" value={all ? money(cost(all)) : '$0.00'} note={all?.unpriced ? `${count(all.unpriced)} requests without a known cost` : 'Every request has a cost'} tone={all?.unpriced ? 'warn' : 'plain'} />
          <Stat label="Input tokens" value={all ? count(all.inputTokens) : '0'} note={all && `${count(all.cachedTokens)} from cache`} />
          <Stat label="Output tokens" value={all ? count(all.outputTokens) : '0'} note={all && `${count(all.reasoningTokens)} for reasoning`} />
          <Stat label="Active members" value={count(all?.users ?? 0)} note={`${count(all?.projects ?? 0)} projects`} />
          <Stat label="Typical latency" value={all ? latency(all.averageLatencyMs) : 'Unknown'} note={all && `95% below ${latency(all.p95LatencyMs)}`} />
        </div>
      )}</Load>
      <div className="console-columns">
        <Panel><DayChart title="Requests per day" dates={dates} series={[{ name: 'Requests', value: index => byDay.get(dates[index])?.requests ?? 0 }]} format={count} empty="No requests in this period." /></Panel>
        <Panel><DayChart title="Cost per day" dates={dates} format={money} empty="No cost recorded in this period."
          series={[{ name: 'From reported tokens', value: index => byDay.get(dates[index])?.pricedMicros ?? 0 }, { name: 'From estimated tokens', value: index => byDay.get(dates[index])?.estimatedMicros ?? 0 }]} /></Panel>
      </div>
      <Panel title="Details" note="Agents that use a subscription often report no tokens. Their requests are counted, and their tokens and cost stay unknown."
        action={<Pick label="Group by" value={group} options={GROUPS} onChange={setGroup} />}>
        <Load from={rows}>{data => (
          <DataTable label="Usage" rows={data} rowKey={row => row.key ?? 'none'} search={row => `${row.label ?? ''} ${row.key ?? ''}`} empty="No usage in this period." columns={[
            { label: GROUPS.find(item => item.value === group)!.label, cell: row => row.label ?? row.key ?? 'Not assigned', sort: row => row.label ?? row.key },
            { label: 'Requests', cell: row => count(row.requests), sort: row => row.requests, numeric: true },
            { label: 'Failed', cell: row => count(row.failed), sort: row => row.failed, numeric: true },
            { label: 'Tool calls', cell: row => count(row.toolCalls), sort: row => row.toolCalls, numeric: true },
            { label: 'Input', cell: row => count(row.inputTokens), sort: row => row.inputTokens, numeric: true },
            { label: 'Output', cell: row => count(row.outputTokens), sort: row => row.outputTokens, numeric: true },
            { label: 'Cost', cell: row => <>{money(cost(row))}{row.estimatedMicros ? <small>{money(row.estimatedMicros)} estimated</small> : null}{row.unpriced > 0 && <small>{count(row.unpriced)} unknown</small>}</>, sort: cost, numeric: true },
            { label: 'Latency', cell: row => latency(row.averageLatencyMs), sort: row => row.averageLatencyMs, numeric: true },
          ]} />
        )}</Load>
      </Panel>
    </>
  );
}

// --- Budgets ---------------------------------------------------------------

const PERIODS: Record<string, string> = { daily: 'Daily', monthly: 'Monthly', custom: 'Custom' };
interface Price { id: string; provider: string; model: string; inputMicros: number; outputMicros: number; cachedMicros: number | null; requestMicros: number; effectiveFrom: string }

export function Budgets() {
  const can = useCan();
  const { request } = useSession();
  const [tab, setTab] = useState<'budgets' | 'prices' | 'unusual'>('budgets');
  const list = useLoad<Budget[]>('/v1/budgets');
  const prices = useLoad<Price[]>('/v1/prices');
  const unusual = useLoad<{ date: string; costMicros: number; typicalMicros: number }[]>('/v1/budgets/anomalies');
  const [edit, setEdit] = useState<Partial<Budget> | null>(null);
  const [remove, setRemove] = useState<Budget | null>(null);
  const [pricing, setPricing] = useState(false);
  const manage = can('budgets.manage');
  return (
    <>
      <PageHead title="Budgets" note="A hard limit stops requests before they are sent. LM Code reserves the expected cost first, so parallel requests cannot pass the limit.">
        {manage && tab === 'budgets' && <button type="button" className="primary" onClick={() => setEdit({ enabled: true, scope: 'organization', period: 'monthly', thresholds: [50, 80, 100] })}>Add budget</button>}
        {manage && tab === 'prices' && <button type="button" className="primary" onClick={() => setPricing(true)}>Add price</button>}
      </PageHead>
      <Tabs label="Budgets" value={tab} onChange={setTab} tabs={[{ id: 'budgets', label: 'Budgets' }, { id: 'prices', label: 'Prices' }, { id: 'unusual', label: 'Unusual spending' }]} />
      {tab === 'budgets' && <Panel><Load from={list}>{rows => (
        <DataTable label="Budgets" rows={rows} rowKey={row => row.id} search={row => row.name + (row.scopeLabel ?? '')} empty="No budget yet. Spending has no limit." columns={[
          { label: 'Budget', cell: row => <>{row.name}<small>{row.scope === 'organization' ? 'Whole organization' : `${words(row.scope)}: ${row.scopeLabel ?? 'deleted'}`}</small></>, sort: row => row.name },
          { label: 'Used', cell: row => <>{money(row.current.spentMicros)} of {money(row.limitMicros + row.current.extraMicros)}<Meter label={row.name} value={row.current.spentMicros} held={row.current.reservedMicros} limit={row.limitMicros + row.current.extraMicros} /></>, sort: row => row.current.spentMicros / (row.limitMicros || 1) },
          { label: 'Forecast', cell: row => row.current.forecastMicros === null ? 'Too early' : <>{money(row.current.forecastMicros)}{row.current.forecastMicros > row.limitMicros + row.current.extraMicros && <small><Badge tone="warn">Above the limit</Badge></small>}</>, numeric: true, sort: row => row.current.forecastMicros },
          { label: 'Period', cell: row => <>{row.period === 'custom' ? `Every ${row.periodDays} days` : PERIODS[row.period]}<small>until {when(row.current.endsAt)}</small></> },
          { label: 'Limit', cell: row => !row.enabled ? <Badge>Disabled</Badge> : row.hard ? <Badge tone="bad">Stops requests</Badge> : <Badge>Warns</Badge> },
          { label: '', cell: row => manage && <span className="ent-actions"><button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button><button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button></span> },
        ]} />
      )}</Load></Panel>}
      {tab === 'prices' && <Panel note="US dollars per million tokens. LM Code has no built-in prices, because contracts differ. A new price applies from now on and does not change past costs."><Load from={prices}>{rows => (
        <DataTable label="Prices" rows={rows} rowKey={row => row.id} search={row => row.provider + row.model} empty="No price yet. Costs stay unknown until you add prices." columns={[
          { label: 'Provider', cell: row => row.provider, sort: row => row.provider },
          { label: 'Model', cell: row => row.model, sort: row => row.model },
          { label: 'Input', cell: row => money(row.inputMicros), numeric: true }, { label: 'Output', cell: row => money(row.outputMicros), numeric: true },
          { label: 'Cached input', cell: row => row.cachedMicros === null ? 'Like input' : money(row.cachedMicros), numeric: true },
          { label: 'Per request', cell: row => money(row.requestMicros), numeric: true },
          { label: 'Valid from', cell: row => when(row.effectiveFrom) },
          { label: '', cell: row => manage && <button type="button" className="secondary" onClick={() => void request('DELETE', `/v1/prices/${row.id}`).then(prices.reload)}>Delete</button> },
        ]} />
      )}</Load></Panel>}
      {tab === 'unusual' && <Panel note="Days that cost far more than the typical day of the four weeks before."><Load from={unusual}>{rows => (
        <DataTable label="Unusual spending" rows={rows} rowKey={row => row.date} empty="No unusual day." columns={[
          { label: 'Day', cell: row => row.date }, { label: 'Cost', cell: row => money(row.costMicros), numeric: true }, { label: 'Typical', cell: row => money(row.typicalMicros), numeric: true },
        ]} />
      )}</Load></Panel>}
      {edit && <BudgetForm budget={edit} onClose={() => setEdit(null)} onSaved={list.reload} />}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Its limit stops applying at once. The recorded usage stays." onConfirm={async () => { await request('DELETE', `/v1/budgets/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
      {pricing && <FormDialog title="Add price" onClose={() => setPricing(false)}
        fields={[
          { name: 'provider', label: 'Provider', required: true, help: 'Such as api:openai or gateway:*. * matches any text.' }, { name: 'model', label: 'Model', required: true, help: '* matches any text.' },
          { name: 'input', label: 'Input, US dollars per million tokens', type: 'number', min: 0, required: true }, { name: 'output', label: 'Output, US dollars per million tokens', type: 'number', min: 0, required: true },
          { name: 'cached', label: 'Cached input, US dollars per million tokens', type: 'number', min: 0 }, { name: 'request', label: 'US dollars per request', type: 'number', min: 0 },
        ]}
        onSubmit={async values => {
          const micros = (value: unknown) => Math.round(Number(value || 0) * 1e6);
          await request('POST', '/v1/prices', { provider: values.provider, model: values.model, inputMicros: micros(values.input), outputMicros: micros(values.output), cachedMicros: values.cached === '' || values.cached === null ? null : micros(values.cached), requestMicros: micros(values.request) });
          prices.reload();
        }} />}
    </>
  );
}

function BudgetForm({ budget, onSaved, onClose }: { budget: Partial<Budget>; onSaved: () => void; onClose: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const teams = useLoad<Team[]>('/v1/teams');
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const members = useLoad<Page<Member>>(can('members.read') ? '/v1/members?limit=200' : null);
  const targets: Record<string, { value: string; label: string }[]> = {
    team: (teams.data ?? []).filter(team => team.kind === 'team').map(team => ({ value: team.id, label: team.name })),
    department: (teams.data ?? []).filter(team => team.kind === 'department').map(team => ({ value: team.id, label: team.name })),
    project: (projects.data ?? []).map(project => ({ value: project.id, label: project.name })),
    user: (members.data?.items ?? []).map(member => ({ value: member.id, label: member.email })),
  };
  // The choices are part of the form, so it opens when they are known.
  if ([teams, projects, members].some(item => item.loading && !item.data)) return null;
  const pickers = Object.entries(targets).map(([scope, options]) => ({ name: `target-${scope}`, label: words(scope), type: 'select' as const, options: [{ value: '', label: 'Choose…' }, ...options], show: (values: Values) => values.scope === scope }));
  return (
    <FormDialog title={budget.id ? 'Edit budget' : 'Add budget'} onClose={onClose}
      fields={[
        { name: 'name', label: 'Name', required: true },
        { name: 'scope', label: 'Applies to', type: 'select', options: ['organization', 'department', 'team', 'user', 'project', 'provider', 'model'].map(value => ({ value, label: value === 'user' ? 'One member' : value === 'organization' ? 'Whole organization' : `One ${value}` })) },
        ...pickers,
        { name: 'target-provider', label: 'Provider', show: values => values.scope === 'provider', help: 'Such as api:openai.' },
        { name: 'target-model', label: 'Model', show: values => values.scope === 'model' },
        { name: 'limit', label: 'Limit in US dollars', type: 'number', min: 0.01, required: true },
        { name: 'period', label: 'Period', type: 'select', options: Object.entries(PERIODS).map(([value, label]) => ({ value, label })) },
        { name: 'periodDays', label: 'Days per period', type: 'number', min: 1, max: 366, show: values => values.period === 'custom' },
        { name: 'hard', label: 'Stop requests at the limit', type: 'check' },
        { name: 'blockUnmeasured', label: 'Also stop requests whose cost is unknown', type: 'check', show: values => !!values.hard, help: 'For models without a price and agents that report no usage.' },
        { name: 'thresholds', label: 'Notify at these percentages', type: 'list' },
        { name: 'enabled', label: 'Enabled', type: 'check' },
      ]}
      initial={{ ...budget, limit: budget.limitMicros ? budget.limitMicros / 1e6 : '', thresholds: (budget.thresholds ?? []).map(String), [`target-${budget.scope}`]: budget.scopeValue ?? '' } as unknown as Values}
      onSubmit={async values => {
        const thresholds = (values.thresholds as string[]).map(Number);
        if (thresholds.some(value => !Number.isInteger(value))) throw new Error('Enter percentages as whole numbers, one per line.');
        const body = {
          name: values.name, scope: values.scope, scopeValue: values.scope === 'organization' ? null : values[`target-${String(values.scope)}`], period: values.period, periodDays: values.period === 'custom' ? values.periodDays || null : null,
          limitMicros: Math.round(Number(values.limit) * 1e6), hard: values.hard, blockUnmeasured: !!values.hard && !!values.blockUnmeasured, thresholds, enabled: values.enabled,
        };
        await request(budget.id ? 'PUT' : 'POST', budget.id ? `/v1/budgets/${budget.id}` : '/v1/budgets', body);
        onSaved();
      }} />
  );
}

// --- Approvals -------------------------------------------------------------

interface Approval { id: string; kind: string; requesterId: string; requesterEmail: string; summary: string; reason: string; status: string; decidedByEmail: string | null; decidedAt: string | null; decisionNote: string; createdAt: string; expiresAt: string }

export function Approvals() {
  const can = useCan();
  const { request, me } = useSession();
  const [status, setStatus] = useState('pending');
  const list = useLoad<Approval[]>(`/v1/approvals${query({ status })}`);
  const [decide, setDecide] = useState<{ item: Approval; approve: boolean } | null>(null);
  const allowed = (item: Approval) => item.status === 'pending' && item.requesterId !== me?.user.id && can(item.kind === 'dlp' ? 'approvals.security' : 'approvals.budget');
  return (
    <>
      <PageHead title="Approvals" note="Requests for blocked content and for more spending. Nobody can approve their own request." />
      <div className="ent-filters"><Pick label="Status" all="Every status" value={status} options={['pending', 'approved', 'denied', 'expired'].map(value => ({ value, label: words(value) }))} onChange={setStatus} /></div>
      <Panel><Load from={list}>{rows => (
        <DataTable label="Requests" rows={rows} rowKey={row => row.id} search={row => row.requesterEmail + row.summary} empty="No request matches." columns={[
          { label: 'Request', cell: row => <>{row.summary}<small>{row.reason}</small></> },
          { label: 'Type', cell: row => row.kind === 'dlp' ? 'Sensitive content' : 'Spending' },
          { label: 'From', cell: row => row.requesterEmail, sort: row => row.requesterEmail },
          { label: 'Date', cell: row => when(row.createdAt), sort: row => row.createdAt },
          { label: 'State', cell: row => <><Badge tone={row.status === 'approved' ? 'good' : row.status === 'denied' ? 'bad' : 'plain'}>{words(row.status)}</Badge>{row.decidedByEmail && <small>{row.decidedByEmail}{row.decisionNote && `: ${row.decisionNote}`}</small>}</> },
          { label: '', cell: row => allowed(row) && <span className="ent-actions"><button type="button" className="secondary" onClick={() => setDecide({ item: row, approve: true })}>Approve</button><button type="button" className="secondary" onClick={() => setDecide({ item: row, approve: false })}>Deny</button></span> },
        ]} />
      )}</Load></Panel>
      {decide && <FormDialog title={decide.approve ? 'Approve request' : 'Deny request'} submit={decide.approve ? 'Approve' : 'Deny'} onClose={() => setDecide(null)}
        note={decide.item.kind === 'dlp' ? 'You do not see the content. Approval lets this person send exactly this content once.' : `${decide.item.summary}. The extra amount applies to the current period.`}
        fields={[{ name: 'note', label: 'Note for the requester', type: 'area' }]}
        onSubmit={async values => { await request('PUT', `/v1/approvals/${decide.item.id}`, { approve: decide.approve, note: values.note }); list.reload(); }} />}
    </>
  );
}
