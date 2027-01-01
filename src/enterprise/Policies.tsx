import { useState } from 'react';
import { message, query, useCan, useLoad, useSession, when, words } from './api';
import { Badge, Confirm, DataTable, FormDialog, Input, Load, PageHead, Panel, Problem, Stat, Tabs, type Field, type Value, type Values } from './ui';
import { Conflicts, PolicyEditor, type Policy, type Review } from './PolicyEditor';
import { LEVEL_OPTIONS, SECTIONS, TOOL_CATEGORIES, read, valueLabel, type Json } from './policyFields';
import type { Device, Member, Page, Project } from './People';
import { OptionSelect } from '../components/ui/OptionSelect';

interface Template { id: string; name: string; description: string; review: string; document: Json }
type View = 'policies' | 'effective' | 'simulate' | 'deployment';

export function Policies({ initial }: { initial?: string }) {
  const can = useCan();
  const { request } = useSession();
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const [view, setView] = useState<View>('policies');
  const [archived, setArchived] = useState(false);
  const list = useLoad<Policy[]>(`/v1/policies${query({ archived })}`);
  const templates = useLoad<Template[]>('/v1/policy/templates');
  const [adding, setAdding] = useState(false);
  if (open) return <PolicyEditor id={open} onBack={() => { setOpen(null); list.reload(); }} />;
  return (
    <>
      <PageHead title="Policies" note="Rules that every device enforces in its own backend. If several policies apply, the strictest rule wins.">
        {can('policies.write') && <button type="button" className="primary" onClick={() => setAdding(true)}>Add policy</button>}
      </PageHead>
      <Tabs label="Policies" value={view} onChange={setView} tabs={[{ id: 'policies', label: 'Policies' }, { id: 'effective', label: 'Effective policy' }, { id: 'simulate', label: 'Simulation' }, { id: 'deployment', label: 'Deployment' }]} />
      {view === 'policies' && (
        <Panel action={null}>
          <Load from={list}>{rows => (
            <DataTable label="Policies" rows={rows} rowKey={row => row.id} search={row => row.name + row.description} onOpen={row => setOpen(row.id)}
              empty="No policy yet. Without a policy, devices of this organization have no restrictions."
              columns={[
                { label: 'Policy', cell: row => row.name, sort: row => row.name },
                { label: 'Description', cell: row => row.description },
                { label: 'State', cell: row => row.archivedAt ? <Badge>Archived</Badge> : row.publishedVersion ? <><Badge tone="good">Version {row.publishedVersion}</Badge>{row.latestVersion !== row.publishedVersion && <small>Version {row.latestVersion} is not published</small>}</> : <Badge tone="warn">Draft</Badge> },
                { label: 'Applies to', cell: row => row.assignments.map(item => item.scope === 'organization' ? 'Everyone' : `${item.scope} ${item.name ?? ''}`).join(', ') || 'Nowhere' },
                { label: 'Changed', cell: row => when(row.updatedAt), sort: row => row.updatedAt },
              ]} />
          )}</Load>
          <label className="ent-inline"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} /> Show archived policies</label>
        </Panel>
      )}
      {view === 'effective' && <Effective />}
      {view === 'simulate' && <Simulation />}
      {view === 'deployment' && <Deployment />}
      {adding && (
        <AddPolicy templates={templates.data ?? []} onClose={() => setAdding(false)} onCreate={async (values, document) => {
          const policy = await request<{ id: string }>('POST', '/v1/policies', { name: values.name, description: values.description, document, note: 'First version' });
          setAdding(false);
          setOpen(policy.id);
        }} />
      )}
    </>
  );
}

function AddPolicy({ templates, onCreate, onClose }: { templates: Template[]; onCreate: (values: Values, document: Json) => Promise<void>; onClose: () => void }) {
  return (
    <FormDialog title="Add policy" submit="Create" onClose={onClose}
      note="A template is a starting point. Review it for your organization. It does not make you compliant with a standard or law."
      fields={[
        { name: 'name', label: 'Name', required: true },
        { name: 'description', label: 'Description' },
        { name: 'template', label: 'Start from', type: 'select', options: [{ value: '', label: 'No restrictions' }, ...templates.map(item => ({ value: item.id, label: item.name }))] },
        ...templates.map((item): Field => ({ name: item.id, label: item.description, type: 'check', help: `${item.review} Select this box when you have read it.`, show: values => values.template === item.id })),
      ]}
      onSubmit={async values => {
        const template = templates.find(item => item.id === values.template);
        if (template && !values[template.id]) throw new Error('Read what the template needs first.');
        await onCreate({ name: values.name, description: values.description || template?.description || '' }, template?.document ?? { schema: 'lmcode.policy/1' });
      }} />
  );
}

/** Choose whose policies to look at. Empty means the organization's own. */
function Who({ value, onChange }: { value: Values; onChange: (value: Values) => void }) {
  const can = useCan();
  const members = useLoad<Page<Member>>(can('members.read') ? '/v1/members?limit=200' : null);
  const devices = useLoad<Page<Device>>(can('devices.read') ? '/v1/devices?limit=200&status=active' : null);
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const pick = (name: string, label: string, options: { id: string; name: string }[]) => (
    <label>{label}<OptionSelect label={label} value={(value[name] as string) ?? ''} onChange={next => onChange({ ...value, [name]: next || null })}>
      <option value="">Any</option>{options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
    </OptionSelect></label>
  );
  return (
    <div className="ent-filters">
      {pick('userId', 'Member', (members.data?.items ?? []).map(item => ({ id: item.id, name: item.email })))}
      {pick('deviceId', 'Device', (devices.data?.items ?? []).map(item => ({ id: item.id, name: `${item.name} (${item.userEmail})` })))}
      {pick('projectId', 'Project', projects.data ?? [])}
    </div>
  );
}

interface EffectiveAnswer {
  layers: { policyId: string; name: string; version: number; scope: string; document: Json }[];
  conflicts: NonNullable<Review['conflicts']>;
  summary: Record<string, unknown>;
}

function Effective() {
  const [who, setWho] = useState<Values>({});
  const answer = useLoad<EffectiveAnswer>(`/v1/policy/effective${query(who as Record<string, string>)}`);
  return (
    <>
      <Who value={who} onChange={setWho} />
      <Load from={answer}>{data => (
        <>
          <Panel title="Policies that apply" note="Each one is checked on its own.">
            <ul className="ent-list">
              {data.layers.map((layer, index) => <li key={index}><span>{layer.name}</span><span>{words(layer.scope)}{layer.version > 0 && `, version ${layer.version}`}</span></li>)}
              {data.layers.length === 0 && <li>No policy applies.</li>}
            </ul>
          </Panel>
          <Panel title="Result">
            <EffectiveSettings documents={data.layers} />
          </Panel>
          <Panel title="Conflicts"><Conflicts review={{ valid: true, problems: [], conflicts: data.conflicts }} /></Panel>
        </>
      )}</Load>
    </>
  );
}

/** Every setting that any policy sets, with the policy it comes from. */
export function EffectiveSettings({ documents, sections = SECTIONS }: { documents: { name: string; document: Json }[]; sections?: typeof SECTIONS }) {
  const rows = sections.flatMap(section => section.settings.flatMap(setting => documents.flatMap(layer => {
    const value = read(layer.document, setting.path);
    if (value === undefined || value === null || value === false || (Array.isArray(value) && !value.length && setting.kind !== 'allowlist')) return [];
    if (setting.kind === 'map') {
      return Object.entries(value as Json).map(([key, item]) => ({ setting: `${setting.label}: ${setting.keys!.find(option => option.value === key)?.label ?? key}`, value: valueLabel(item), from: layer.name }));
    }
    return [{ setting: setting.label, value: valueLabel(value), from: layer.name }];
  })));
  return (
    <DataTable label="Settings" rows={rows} rowKey={row => `${row.setting}|${row.from}|${row.value}`} search={row => row.setting + row.value + row.from} empty="No setting is restricted."
      columns={[
        { label: 'Setting', cell: row => row.setting, sort: row => row.setting },
        { label: 'Rule', cell: row => row.value, sort: row => row.value },
        { label: 'Policy', cell: row => row.from, sort: row => row.from },
      ]} />
  );
}

interface Outcome { decision: { effect: string }; explanation: string; inspection?: { action: string; findings: { label: string; action: string; encoded: boolean }[] } }
const SCENARIOS: Record<string, Field[]> = {
  inference: [
    { name: 'provider', label: 'Provider', required: true, help: 'Such as api:openai, local or agent:claude.' },
    { name: 'endpoint', label: 'Address' },
    { name: 'model', label: 'Model' },
    { name: 'level', label: 'Content', type: 'select', options: LEVEL_OPTIONS },
    { name: 'images', label: 'With images', type: 'check' },
    { name: 'files', label: 'With files', type: 'check' },
  ],
  tool: [
    { name: 'category', label: 'Tool type', type: 'select', options: TOOL_CATEGORIES },
    { name: 'name', label: 'Tool name', help: 'For example run_shell. Optional.' },
    { name: 'command', label: 'Command' },
    { name: 'host', label: 'Host' },
    { name: 'connector', label: 'Connector' },
    { name: 'path', label: 'File path' },
    { name: 'write', label: 'Changes the file', type: 'check' },
  ],
  content: [{ name: 'text', label: 'Sample text', type: 'area', required: true, help: 'Use invented data. The sample is sent to your organization’s server and is not stored.' }],
};

function Simulation() {
  const { request } = useSession();
  const [who, setWho] = useState<Values>({});
  const [kind, setKind] = useState('tool');
  const [values, setValues] = useState<Values>({ category: 'shell', level: 'internal' });
  const [result, setResult] = useState<Outcome | null>(null);
  const [error, setError] = useState('');
  const run = async () => {
    setError('');
    setResult(null);
    const scenario: Record<string, Value> = { kind };
    for (const field of SCENARIOS[kind]) {
      const value = values[field.name];
      if (value !== '' && value !== null && value !== undefined) scenario[field.name] = value;
    }
    if (kind === 'tool') scenario.name ??= String(values.category);
    try {
      setResult(await request<Outcome>('POST', '/v1/policy/simulate', { who, scenario }));
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <>
      <Who value={who} onChange={setWho} />
      <Panel title="Try an action" note="Shows what the published policies decide. Nothing is run or sent to an AI provider.">
        <Tabs label="Kind of action" value={kind} onChange={next => { setKind(next); setResult(null); }} tabs={[{ id: 'tool', label: 'Tool' }, { id: 'inference', label: 'AI request' }, { id: 'content', label: 'Content' }]} />
        <form onSubmit={event => { event.preventDefault(); void run(); }}>
          <div className="ent-grid">{SCENARIOS[kind].map(field => <Input key={field.name} field={field} value={values[field.name]} onChange={value => setValues({ ...values, [field.name]: value })} />)}</div>
          <div className="ent-modal-actions"><button type="submit" className="primary">Check</button></div>
        </form>
        {error && <Problem text={error} />}
        {result && (
          <div role="status">
            <p><Badge tone={result.decision.effect === 'allow' ? 'good' : result.decision.effect === 'ask' ? 'warn' : 'bad'}>{valueLabel(result.decision.effect)}</Badge> {result.explanation}</p>
            {result.inspection && result.inspection.findings.length > 0 && <ul className="ent-list">{result.inspection.findings.map((finding, index) => <li key={index}><span>{finding.label}{finding.encoded && ' (encoded)'}</span><span>{valueLabel(finding.action)}</span></li>)}</ul>}
          </div>
        )}
      </Panel>
    </>
  );
}

interface DeploymentAnswer { revision: number; devices: number; upToDate: number; waiting: number; failed: number; stale: number }

export function Deployment() {
  const can = useCan();
  const { request, go } = useSession();
  const answer = useLoad<DeploymentAnswer>('/v1/policy/deployment');
  const [rotate, setRotate] = useState(false);
  return (
    <>
      <Load from={answer}>{data => (
        <div className="ent-stats">
          <Stat label="Current revision" value={data.revision} />
          <Stat label="Up to date" value={`${data.upToDate} of ${data.devices}`} note="Devices" />
          <Stat label="Waiting" value={data.waiting} note="Have an older revision" tone={data.waiting ? 'warn' : 'plain'} onOpen={go && (() => go('/devices'))} />
          <Stat label="Expired" value={data.stale} note="No contact for too long" tone={data.stale ? 'warn' : 'plain'} />
          <Stat label="Failed" value={data.failed} note="Rejected the policy" tone={data.failed ? 'bad' : 'plain'} onOpen={go && (() => go('/devices'))} />
        </div>
      )}</Load>
      {go && can('policies.publish') && (
        <Panel title="Managed file" note="For computers that you manage with an operating system tool, or that have no contact with this server. Place the file where only administrators can write. The deployment guide lists the paths.">
          <div className="ent-actions">
            <a className="secondary" href="/v1/policy/export-bundle" download>Download managed.json</a>
            <button type="button" className="secondary" onClick={() => setRotate(true)}>Replace signing key</button>
          </div>
        </Panel>
      )}
      {rotate && <Confirm title="Replace the signing key?" action="Replace key" text="Connected devices accept the new key at their next contact. You must replace every managed file that pins the old key."
        onConfirm={async () => { await request('POST', '/v1/policy/keys/rotate'); answer.reload(); }} onClose={() => setRotate(false)} />}
    </>
  );
}
