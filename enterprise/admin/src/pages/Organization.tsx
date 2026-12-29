import { useState } from 'react';
import { count, useCan, useLoad, useSession, when, words } from '../../../../src/enterprise/api';
import { PersonPicker, type Project } from '../../../../src/enterprise/People';
import { Deployment } from '../../../../src/enterprise/Policies';
import { Badge, Confirm, DataTable, FormDialog, Input, Load, Modal, PageHead, Panel, Problem, Secret, Stat, type Field, type Values } from '../../../../src/enterprise/ui';

interface Org { id: string; name: string; slug: string; settings: Record<string, string | number | boolean | null>; createdAt: string; policyRevision: number; counts: { members: number; teams: number; projects: number; devices: number } }
interface Deletion { id: string; userId: string; userEmail: string | null; reason: string; status: string; runAfter: string; completedAt: string | null; createdAt: string }

export function Organization() {
  const can = useCan();
  const { request, go } = useSession();
  const org = useLoad<Org>('/v1/organization');
  const deletions = useLoad<Deletion[]>(can('audit.manage') ? '/v1/deletion-requests' : null);
  const [rename, setRename] = useState(false);
  const [person, setPerson] = useState(false);
  const [remove, setRemove] = useState<{ id: string; email: string } | null>(null);
  return (
    <>
      <PageHead title="Organization">{can('organization.manage') && <button type="button" className="secondary" onClick={() => setRename(true)}>Rename</button>}</PageHead>
      <Load from={org}>{data => (
        <>
          <Panel>
            <dl className="ent-pairs"><dt>Name</dt><dd>{data.name}</dd><dt>Short name</dt><dd>{data.slug}. People enter it to join.</dd><dt>Server address</dt><dd>{location.origin}</dd><dt>Created</dt><dd>{when(data.createdAt)}</dd></dl>
          </Panel>
          <div className="ent-stats">
            <Stat label="Members" value={count(data.counts.members)} onOpen={() => go!('/members')} /><Stat label="Teams" value={count(data.counts.teams)} onOpen={() => go!('/teams')} />
            <Stat label="Projects" value={count(data.counts.projects)} onOpen={() => go!('/teams')} /><Stat label="Devices" value={count(data.counts.devices)} onOpen={() => go!('/devices')} />
          </div>
          {rename && <FormDialog title="Rename organization" initial={{ name: data.name }} fields={[{ name: 'name', label: 'Name', required: true }]} onClose={() => setRename(false)} onSubmit={async values => { await request('PATCH', '/v1/organization', values); org.reload(); }} />}
        </>
      )}</Load>
      {can('audit.export') && (
        <Panel title="Evidence" note="Configuration, roles, policies, devices and verification results in one archive, for SOC 2, ISO 27001 or GDPR work. It shows what is configured. It does not certify compliance." action={<a className="secondary" href="/v1/evidence" download>Download evidence</a>}>
          <p>Export audit events separately on the Audit Logs page.</p>
        </Panel>
      )}
      {deletions.data && (
        <Panel title="Deletion requests" note="Deletes a person’s account data after a waiting period. Audit events keep a pseudonym, so the log stays verifiable." action={<button type="button" className="secondary" onClick={() => setPerson(true)}>Request deletion</button>}>
          <DataTable label="Deletion requests" rows={deletions.data} rowKey={row => row.id} empty="No request." columns={[
            { label: 'Person', cell: row => row.userEmail ?? row.userId }, { label: 'Reason', cell: row => row.reason },
            { label: 'State', cell: row => row.status === 'pending' ? `Runs ${when(row.runAfter)}` : `${words(row.status)}${row.completedAt ? `, ${when(row.completedAt)}` : ''}` },
            { label: '', cell: row => row.status === 'pending' && <button type="button" className="secondary" onClick={() => void request('DELETE', `/v1/deletion-requests/${row.id}`).then(deletions.reload)}>Cancel</button> },
          ]} />
        </Panel>
      )}
      {person && <PersonPicker title="Whose data should be deleted?" onClose={() => setPerson(false)} onPick={async found => setRemove(found)} />}
      {remove && <FormDialog title={`Delete the data of ${remove.email}?`} submit="Request deletion" onClose={() => setRemove(null)} note="You can cancel the request during the waiting period." fields={[{ name: 'reason', label: 'Reason', required: true }]}
        onSubmit={async values => { await request('POST', '/v1/deletion-requests', { userId: remove.id, reason: values.reason }); deletions.reload(); }} />}
    </>
  );
}

// --- Settings --------------------------------------------------------------

const SETTINGS: { title: string; note?: string; fields: Field[] }[] = [
  { title: 'Sign-in', fields: [
    { name: 'requireSso', label: 'Require single sign-on', type: 'check', help: 'One-time codes stop working. Test your sign-in connection first.' },
    { name: 'sessionHours', label: 'Console session in hours', type: 'number', min: 1, required: true },
    { name: 'desktopSessionDays', label: 'Desktop session in days', type: 'number', min: 1, required: true },
  ] },
  { title: 'Policies', fields: [{ name: 'requireSecondApprover', label: 'Someone other than the author must publish a policy', type: 'check' }] },
  { title: 'Retention', note: 'Older data is deleted by a daily job.', fields: [
    { name: 'auditRetentionDays', label: 'Audit events in days', type: 'number', min: 1, required: true },
    { name: 'usageRetentionDays', label: 'Usage records in days', type: 'number', min: 1, required: true },
    { name: 'shareMaxDays', label: 'Longest sharing time in days', type: 'number', min: 1, required: true },
    { name: 'deletionDelayDays', label: 'Waiting period before deletion in days', type: 'number', min: 0, required: true },
  ] },
  { title: 'Knowledge search', fields: [{ name: 'embeddingModel', label: 'Embedding model', help: 'The name of a model on the Models page. Leave empty for text search only.' }] },
];

export function OrganizationSettings() {
  const org = useLoad<Org>('/v1/organization');
  return <><PageHead title="Settings" note="Apply to the whole organization." /><Load from={org}>{data => <SettingsForm key={JSON.stringify(data.settings)} org={data} onSaved={org.reload} />}</Load></>;
}

function SettingsForm({ org, onSaved }: { org: Org; onSaved: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const [values, setValues] = useState<Values>(org.settings);
  const [state, setState] = useState<{ error?: string; saved?: boolean; busy?: boolean }>({});
  const manage = can('organization.manage');
  return (
    <form onSubmit={event => {
      event.preventDefault();
      setState({ busy: true });
      request('PATCH', '/v1/organization', { settings: { ...values, embeddingModel: values.embeddingModel || null } }).then(() => { setState({ saved: true }); onSaved(); }, e => setState({ error: e instanceof Error ? e.message : String(e) }));
    }}>
      <fieldset className="ent-bare" disabled={!manage}>
        {SETTINGS.map(section => <Panel key={section.title} title={section.title} note={section.note}><div className="ent-grid">{section.fields.map(field => <Input key={field.name} field={field} value={values[field.name]} onChange={value => { setValues({ ...values, [field.name]: value }); setState({}); }} />)}</div></Panel>)}
      </fieldset>
      {state.error && <Problem text={state.error} />}
      {state.saved && <p role="status" className="ent-note">Saved.</p>}
      {manage && <button type="submit" className="primary" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save settings'}</button>}
    </form>
  );
}

// --- Integrations ----------------------------------------------------------

interface Connection { id: string; name: string; kind: string; issuer: string; clientId: string; hasSecret: boolean; allowedDomains: string[]; provision: boolean; defaultRole: string; requireMfa: boolean; enabled: boolean }
interface Token { id: string; name: string; purpose: string; hint: string; userEmail: string | null; projectId: string | null; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null }
interface Webhook { id: string; name: string; url: string; format: string; categories: string[]; enabled: boolean; failures: number; lastSuccessAt: string | null; lastError: string | null; waiting: number }
const KINDS: Record<string, string> = { entra: 'Microsoft Entra ID', okta: 'Okta', google: 'Google Workspace', keycloak: 'Keycloak', 'saml-broker': 'SAML through a broker', oidc: 'Other OpenID Connect' };
const PURPOSES: Record<string, string> = { scim: 'User provisioning (SCIM)', siem: 'Event stream (SIEM)', gateway: 'AI gateway key' };
const EVENTS = ['authentication', 'membership', 'device', 'modelUsage', 'toolExecution', 'permission', 'policyChange', 'policyViolation', 'dlp', 'fileAccess', 'connector', 'administration', 'dataExport', 'scheduledTask', 'budget', 'knowledge', 'resource', 'collaboration', 'gateway'].map(value => ({ value, label: words(value) }));

export function Integrations() {
  const can = useCan();
  return (
    <>
      <PageHead title="Integrations" note="Connect your identity provider, your security tools and your own applications." />
      {can('identity.manage') && <Connections />}
      <Tokens />
      {can('integrations.manage') && <Webhooks />}
    </>
  );
}

function Connections() {
  const { request } = useSession();
  const list = useLoad<Connection[]>('/v1/sign-in-connections');
  const [edit, setEdit] = useState<Partial<Connection> | null>(null);
  const [remove, setRemove] = useState<Connection | null>(null);
  return (
    <Panel title="Single sign-on" note={<>Register this redirect address with your identity provider: <code>{location.origin}/v1/auth/oidc/callback</code></>} action={<button type="button" className="secondary" onClick={() => setEdit({ kind: 'entra', enabled: true, provision: false, defaultRole: 'member', allowedDomains: [] })}>Add connection</button>}>
      <Load from={list}>{rows => (
        <DataTable label="Sign-in connections" rows={rows} rowKey={row => row.id} empty="No connection yet. Members sign in with one-time codes." columns={[
          { label: 'Name', cell: row => <>{row.name}<small>{row.issuer}</small></> }, { label: 'Provider', cell: row => KINDS[row.kind] ?? row.kind },
          { label: 'Allowed domains', cell: row => row.allowedDomains.join(', ') || 'All' }, { label: 'New people', cell: row => row.provision ? `Get an account as ${words(row.defaultRole).toLowerCase()}` : 'Need an invitation' },
          { label: 'Second factor', cell: row => row.requireMfa ? 'Required' : 'Decided by the provider' }, { label: 'State', cell: row => row.enabled ? <Badge tone="good">Enabled</Badge> : <Badge>Disabled</Badge> },
          { label: '', cell: row => <span className="ent-actions"><button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button><button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button></span> },
        ]} />
      )}</Load>
      {edit && <FormDialog title={edit.id ? 'Edit connection' : 'Add connection'} onClose={() => setEdit(null)} initial={{ ...edit, clientSecret: '' } as Values}
        fields={[
          { name: 'name', label: 'Name on the sign-in button', required: true }, { name: 'kind', label: 'Provider', type: 'select', options: Object.entries(KINDS).map(([value, label]) => ({ value, label })), help: 'For SAML, connect a broker such as Keycloak that speaks OpenID Connect.' },
          { name: 'issuer', label: 'Issuer address', required: true, help: 'LM Code reads the other addresses from it.' }, { name: 'clientId', label: 'Client ID', required: true },
          { name: 'clientSecret', label: edit.hasSecret ? 'New client secret' : 'Client secret', type: 'password', help: edit.hasSecret ? 'Leave empty to keep the stored secret.' : undefined },
          { name: 'allowedDomains', label: 'Allowed email domains', type: 'list' }, { name: 'provision', label: 'Create accounts at the first sign-in', type: 'check' },
          { name: 'defaultRole', label: 'Role for new accounts', type: 'select', options: [{ value: 'member', label: 'Read-only Member' }, { value: 'developer', label: 'Developer' }], show: values => !!values.provision },
          { name: 'requireMfa', label: 'Accept only sign-ins with a second factor', type: 'check', help: 'Your provider must report the method that was used.' }, { name: 'enabled', label: 'Enabled', type: 'check' },
        ]}
        onSubmit={async values => { await request(edit.id ? 'PUT' : 'POST', edit.id ? `/v1/sign-in-connections/${edit.id}` : '/v1/sign-in-connections', { ...values, clientSecret: values.clientSecret || null }); list.reload(); }} />}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Nobody can sign in through it any more. Existing sessions continue." onConfirm={async () => { await request('DELETE', `/v1/sign-in-connections/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
    </Panel>
  );
}

function Tokens() {
  const can = useCan();
  const { request } = useSession();
  const list = useLoad<Token[]>('/v1/api-tokens');
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');
  const [revoke, setRevoke] = useState<Token | null>(null);
  const purposes = [['gateway', 'gateway.use'], ['scim', 'identity.manage'], ['siem', 'integrations.manage']].filter(([, permission]) => can(permission)).map(([id]) => ({ value: id, label: PURPOSES[id] }));
  return (
    <Panel title="Keys and tokens" note={<>Gateway, for OpenAI and Claude clients: <code>{location.origin}/gateway/v1</code>. Provisioning: <code>{location.origin}/scim/v2</code>. Event stream: <code>{location.origin}/v1/audit/stream</code></>} action={purposes.length > 0 && <button type="button" className="secondary" onClick={() => setAdding(true)}>Create</button>}>
      <Load from={list}>{rows => (
        <DataTable label="Keys and tokens" rows={rows} rowKey={row => row.id} empty="No key or token yet." columns={[
          { label: 'Name', cell: row => <>{row.name}<small>…{row.hint}</small></> }, { label: 'Use', cell: row => PURPOSES[row.purpose] ?? row.purpose }, { label: 'Owner', cell: row => row.userEmail ?? 'Organization' },
          { label: 'Last used', cell: row => when(row.lastUsedAt) }, { label: 'Expires', cell: row => row.revokedAt ? <Badge tone="bad">Revoked</Badge> : row.expiresAt ? when(row.expiresAt) : 'Never' },
          { label: '', cell: row => !row.revokedAt && <button type="button" className="secondary" onClick={() => setRevoke(row)}>Revoke</button> },
        ]} />
      )}</Load>
      {adding && <FormDialog title="Create key or token" submit="Create" onClose={() => setAdding(false)} initial={{ expiresInDays: 90 }}
        fields={[
          { name: 'name', label: 'Name', required: true }, { name: 'purpose', label: 'Use', type: 'select', options: purposes },
          { name: 'projectId', label: 'Project', type: 'select', show: values => values.purpose === 'gateway', help: 'Its policies and budgets apply to every request with this key.', options: [{ value: '', label: 'No project' }, ...(projects.data ?? []).map(item => ({ value: item.id, label: item.name }))] },
          { name: 'expiresInDays', label: 'Valid for days', type: 'number', min: 1, max: 730, required: true },
        ]}
        onSubmit={async values => { const answer = await request<{ value: string }>('POST', '/v1/api-tokens', { ...values, projectId: values.purpose === 'gateway' ? values.projectId || null : null }); setValue(answer.value); list.reload(); }} />}
      {value && <Secret title="Copy it now" note="Store it in a password manager. It is not shown again." value={value} onClose={() => setValue('')} />}
      {revoke && <Confirm title={`Revoke ${revoke.name}?`} action="Revoke" text="Everything that uses it stops working at once." onConfirm={async () => { await request('DELETE', `/v1/api-tokens/${revoke.id}`); list.reload(); }} onClose={() => setRevoke(null)} />}
    </Panel>
  );
}

function Webhooks() {
  const { request } = useSession();
  const list = useLoad<Webhook[]>('/v1/webhooks');
  const [edit, setEdit] = useState<Partial<Webhook> | null>(null);
  const [remove, setRemove] = useState<Webhook | null>(null);
  const [secret, setSecret] = useState('');
  const [history, setHistory] = useState<Webhook | null>(null);
  const [note, setNote] = useState('');
  return (
    <Panel title="Event delivery" note="Sends audit events to a webhook or to Splunk. Failed deliveries are repeated in order, so no event is skipped." action={<button type="button" className="secondary" onClick={() => setEdit({ format: 'json', enabled: true, categories: [] })}>Add destination</button>}>
      {note && <p role="status" className="ent-note">{note}</p>}
      <Load from={list}>{rows => (
        <DataTable label="Event delivery" rows={rows} rowKey={row => row.id} empty="No destination yet." columns={[
          { label: 'Name', cell: row => <>{row.name}<small>{row.url}</small></> }, { label: 'Format', cell: row => row.format === 'splunk' ? 'Splunk' : 'JSON webhook' }, { label: 'Events', cell: row => row.categories.map(words).join(', ') || 'All' },
          { label: 'State', cell: row => !row.enabled ? <Badge>Disabled</Badge> : row.failures ? <><Badge tone="bad">{row.failures} failures</Badge><small>{row.lastError}</small></> : <><Badge tone="good">Working</Badge><small>Last delivery {when(row.lastSuccessAt)}</small></> },
          { label: 'Waiting', cell: row => count(row.waiting), numeric: true },
          { label: '', cell: row => <span className="ent-actions">
            <button type="button" className="secondary" onClick={() => { setNote('Sending a test event…'); request('POST', `/v1/webhooks/${row.id}/test`).then(() => setNote(`${row.name} accepted the test event.`), e => setNote(`${row.name}: ${e instanceof Error ? e.message : String(e)}`)); }}>Test</button>
            <button type="button" className="secondary" onClick={() => setHistory(row)}>History</button><button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button><button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button>
          </span> },
        ]} />
      )}</Load>
      {edit && <FormDialog title={edit.id ? 'Edit destination' : 'Add destination'} onClose={() => setEdit(null)} initial={edit as Values}
        fields={[
          { name: 'name', label: 'Name', required: true }, { name: 'url', label: 'Address', required: true }, { name: 'format', label: 'Format', type: 'select', options: [{ value: 'json', label: 'JSON webhook' }, { value: 'splunk', label: 'Splunk HTTP Event Collector' }] },
          { name: 'secret', label: 'Event Collector token', type: 'password', show: values => values.format === 'splunk', help: edit.id ? 'Leave empty to keep the stored token.' : undefined }, { name: 'categories', label: 'Events (none selected means all)', type: 'many', options: EVENTS }, { name: 'enabled', label: 'Enabled', type: 'check' },
        ]}
        onSubmit={async values => { const answer = await request<{ signingSecret?: string } | undefined>(edit.id ? 'PUT' : 'POST', edit.id ? `/v1/webhooks/${edit.id}` : '/v1/webhooks', { ...values, secret: values.secret || null }); if (answer?.signingSecret) setSecret(answer.signingSecret); list.reload(); }} />}
      {secret && <Secret title="Signing secret" note="Use it to check that events come from this server. It is not shown again." value={secret} onClose={() => setSecret('')} />}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Events are no longer sent there." onConfirm={async () => { await request('DELETE', `/v1/webhooks/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
      {history && <Deliveries webhook={history} onClose={() => setHistory(null)} />}
    </Panel>
  );
}

function Deliveries({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const list = useLoad<{ fromSeq: number; toSeq: number; ok: boolean; status: number | null; error: string | null; attemptedAt: string }[]>(`/v1/webhooks/${webhook.id}/deliveries`);
  return (
    <Modal title={`Deliveries to ${webhook.name}`} wide onClose={onClose}>
      <Load from={list}>{rows => <DataTable label="Deliveries" rows={rows} rowKey={row => `${row.attemptedAt}-${row.fromSeq}`} empty="Nothing was sent yet." columns={[
        { label: 'Time', cell: row => when(row.attemptedAt) }, { label: 'Events', cell: row => `${row.fromSeq} to ${row.toSeq}` }, { label: 'Result', cell: row => row.ok ? <Badge tone="good">Delivered</Badge> : <><Badge tone="bad">Failed{row.status && ` (${row.status})`}</Badge><small>{row.error}</small></> },
      ]} />}</Load>
      <div className="ent-modal-actions"><button type="button" className="secondary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

// --- Deployment ------------------------------------------------------------

export function DeploymentPage() {
  const server = useLoad<{ version: string; policySchema: string; features: string[] }>('/v1/capabilities');
  const ready = useLoad<{ status: string }>('/readyz');
  return (
    <>
      <PageHead title="Deployment" note="How the current policy reached your devices, and the state of this server." />
      <Deployment />
      <Panel title="Server">
        <Load from={server}>{data => (
          <dl className="ent-pairs">
            <dt>Version</dt><dd>{data.version}</dd><dt>State</dt><dd>{ready.data ? <Badge tone="good">Ready</Badge> : ready.error ? <Badge tone="bad">{ready.error}</Badge> : 'Checking…'}</dd>
            <dt>Policy format</dt><dd>{data.policySchema}</dd><dt>Address</dt><dd>{location.origin}</dd>
          </dl>
        )}</Load>
      </Panel>
    </>
  );
}
