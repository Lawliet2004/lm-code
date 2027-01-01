import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { errorMessage } from '../lib/api';
import type { Page } from '../components/Sidebar';
import { RequestError, SessionContext, count, message, useCan, useLoad, useSession, when, words, type Me, type Request } from './api';
import { Members, Devices, Roles, Teams } from './People';
import { Models, Providers } from './Providers';
import { Deployment, EffectiveSettings, Policies } from './Policies';
import { SECTIONS, type Json } from './policyFields';
import { refreshEnterprise, useManaged, type Limits, type ManagedStatus } from './status';
import { Badge, Confirm, DataTable, FormDialog, Load, Modal, PageHead, Panel, Parts, Problem, Stat, Tabs } from './ui';
import { native } from './native';

export interface DevicePolicy { layers: { name: string; scope: string; version: number; document: Json }[]; projects: string[]; expired: boolean; limits: Limits }
export interface SignInOptions { organization: { id: string; name: string; slug: string }; connections: { id: string; name: string; kind: string }[]; codes: boolean }
export interface SharedResource {
  id: string; kind: string; name: string; description: string; version: number; content: Json;
  capabilities: string[]; mandatory: boolean; installedVersion: number | null;
}

const request: Request = async <T,>(method: string, path: string, body?: unknown) => {
  const answer = await native.request(method, path, body);
  if (answer.error) throw new RequestError(answer.error.message, answer.error.code);
  return answer.ok as T;
};

/** Gives the shared pages the signed-in user and the desktop's connection. */
export function DesktopSession({ children }: { children: ReactNode }) {
  const managed = useManaged();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const signedIn = !!managed?.signedIn;
  const organization = managed?.organization.id;
  const load = useCallback(() => {
    setError('');
    if (!signedIn) { setMe(null); return; }
    request<Me>('GET', '/v1/me').then(setMe, e => setError(message(e)));
  }, [signedIn, organization]);
  useEffect(load, [load]);
  const session = useMemo(() => ({ request, me }), [me]);
  if (!managed) return null;
  if (!signedIn) return <Problem text="Sign in to your organization to use this page." />;
  if (error) return <Problem text={error} retry={load} />;
  if (!me) return <p className="ent-empty" role="status">Loading…</p>;
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export interface OrganizationSettingsProps { page: Page; navigate: (page: Page) => void; projectPath?: string; onStartInChat: (prompt: string) => void }

export default function OrganizationSettings(props: OrganizationSettingsProps) {
  const managed = useManaged();
  return <div className="settings-page ent">{managed ? <ManagedPage {...props} managed={managed} /> : <Join />}</div>;
}

function ManagedPage({ page, navigate, projectPath, onStartInChat, managed }: OrganizationSettingsProps & { managed: ManagedStatus }) {
  switch (page) {
    case 'org-members': return <DesktopSession><People /></DesktopSession>;
    case 'org-policies': return <ManagedPolicies projectPath={projectPath} />;
    case 'org-ai': return <Rules title="AI providers and models" note="What your organization allows for AI requests on this device." sections={['ai', 'agents']} projectPath={projectPath}>
      <DesktopSession><Upstream /></DesktopSession></Rules>;
    case 'org-tools': return <Rules title="Tool permissions" note="These rules also apply in Full access mode." sections={['tools']} projectPath={projectPath} />;
    case 'org-devices': return <DesktopSession><Devices /></DesktopSession>;
    case 'org-sync': return <Synchronization managed={managed} />;
    case 'org-security': return <Security managed={managed} />;
    case 'org-shared': return <Library projectPath={projectPath} onStartInChat={onStartInChat} />;
    default: return <Organization managed={managed} navigate={navigate} />;
  }
}

// --- Joining ---------------------------------------------------------------

function Join({ managed }: { managed?: ManagedStatus }) {
  const [server, setServer] = useState(managed?.server ?? '');
  const [slug, setSlug] = useState('');
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const run = async (what: string, action: () => Promise<unknown>) => {
    setBusy(what);
    setError('');
    try { await action(); } catch (e) { setError(errorMessage(e)); }
    setBusy('');
  };
  const signIn = (method: { connection?: string; code?: string }) => run(method.code ? 'code' : 'browser', async () => {
    await native.signIn({ server, organization: slug.trim(), ...method });
    await refreshEnterprise();
  });
  const find = (event: FormEvent) => {
    event.preventDefault();
    void run('find', async () => setOptions(await native.signInOptions(server, slug)));
  };
  return (
    <>
      {!managed && <PageHead title="Organization" note="LM Code works without an organization. Join one if your company runs LM Code Enterprise. Its administrators then decide which AI providers and tools this app may use, and they can see security events." />}
      <Panel title={managed ? 'Sign in' : 'Join an organization'} note="Your administrator gives you both values.">
        <form onSubmit={find}>
          <div className="ent-grid">
            <div className="ent-field"><label htmlFor="org-server">Server address</label><input id="org-server" type="url" required placeholder="https://lmcode.example.com" value={server} onChange={event => { setServer(event.target.value); setOptions(null); }} /></div>
            <div className="ent-field"><label htmlFor="org-slug">Organization</label><input id="org-slug" required placeholder="acme" value={slug} onChange={event => { setSlug(event.target.value); setOptions(null); }} /></div>
          </div>
          {!options && <div className="ent-modal-actions"><button type="submit" className="primary" disabled={!!busy}>{busy ? 'Connecting…' : 'Continue'}</button></div>}
        </form>
        {options && (
          <div>
            <p className="ent-note">Join {options.organization.name}:</p>
            <div className="ent-actions">
              {options.connections.map(connection => <button key={connection.id} type="button" className="primary" disabled={!!busy} onClick={() => void signIn({ connection: connection.id })}>Sign in with {connection.name}</button>)}
              {busy === 'browser' && <button type="button" className="secondary" onClick={() => void native.cancelSignIn()}>Cancel sign-in</button>}
            </div>
            {busy === 'browser' && <p role="status" className="ent-note">Complete the sign-in in your browser.</p>}
            {options.codes && (
              <form onSubmit={event => { event.preventDefault(); void signIn({ code }); }}>
                <div className="ent-field"><label htmlFor="org-code">Invitation code</label><input id="org-code" required autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} /></div>
                <div className="ent-modal-actions"><button type="submit" className="primary" disabled={!!busy}>{busy === 'code' ? 'Joining…' : 'Join with code'}</button></div>
              </form>
            )}
            {!options.codes && !options.connections.length && <Problem text="This organization has no sign-in method yet. Ask your administrator." />}
          </div>
        )}
        {error && <Problem text={error} />}
      </Panel>
    </>
  );
}

const CONDITION = { current: ['good', 'Active'], blocked: ['bad', 'Blocked'], revoked: ['bad', 'Removed'] } as const;

function Organization({ managed, navigate }: { managed: ManagedStatus; navigate: (page: Page) => void }) {
  const [dialog, setDialog] = useState<'leave' | 'signOut' | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [tone, label] = CONDITION[managed.condition.state];
  const act = async (action: () => Promise<unknown>) => { await action(); await refreshEnterprise(); };
  return (
    <>
      <PageHead title={managed.organization.name} note="Your organization manages this copy of LM Code." />
      {managed.condition.message && <Problem text={managed.condition.message} />}
      {error && <Problem text={error} />}
      <Panel>
        <dl className="ent-pairs">
          <dt>State</dt><dd><Badge tone={tone}>{label}</Badge> {managed.expired && <Badge tone="warn">Offline limits apply</Badge>}</dd>
          <dt>Account</dt><dd>{managed.user ? managed.user.name && managed.user.name !== managed.user.email ? `${managed.user.name} (${managed.user.email})` : managed.user.email : 'None'}{!managed.signedIn && ' · signed out'}</dd>
          <dt>Server</dt><dd>{managed.server ?? 'None. The policy comes from a file on this device.'}</dd>
          <dt>Managed by</dt><dd>{managed.deviceManaged ? 'An administrator of this computer' : 'Your sign-in'}</dd>
          <dt>Threads</dt><dd>{managed.conversations ? `${count(managed.conversations)} belong to this organization` : 'None belong to this organization yet'}</dd>
        </dl>
        <div className="ent-modal-actions">
          <button type="button" className="secondary" onClick={() => navigate('org-sync')}>Synchronization</button>
          {managed.signedIn && <button type="button" className="secondary" onClick={() => setDialog('signOut')}>Sign out</button>}
          {managed.canLeave && <button type="button" className="secondary" onClick={() => setDialog('leave')}>Leave organization</button>}
        </div>
      </Panel>
      {!managed.signedIn && managed.server !== null && <Join managed={managed} />}
      {managed.signedIn && <DesktopSession><Account /></DesktopSession>}
      {!managed.deviceManaged && (
        <Panel title="Your organizations" action={!adding && managed.signedIn && <button type="button" className="secondary" onClick={() => setAdding(true)}>Join another</button>}>
          <ul className="ent-list">{managed.organizations.map(item => (
            <li key={item.id}><span>{item.name}</span>{item.id === managed.organization.id ? <Badge tone="good">In use</Badge>
              : <button type="button" className="secondary" onClick={() => act(() => native.switch(item.id)).catch(e => setError(errorMessage(e)))}>Switch</button>}</li>
          ))}</ul>
        </Panel>
      )}
      {adding && <Join managed={{ ...managed, server: '' }} />}
      {dialog === 'signOut' && <Confirm title="Sign out?" action="Sign out" text="The organization’s rules stay in force on this device. Shared content is not available until you sign in again."
        onConfirm={() => act(native.signOut)} onClose={() => setDialog(null)} />}
      {dialog === 'leave' && <Confirm title={`Leave ${managed.organization.name}?`} action="Leave and delete" text={`LM Code returns to personal use on this device. ${managed.conversations} threads that belong to the organization are deleted from this device. Your personal threads stay.`}
        onConfirm={() => act(native.leave)} onClose={() => setDialog(null)} />}
    </>
  );
}

function Account() {
  const { me } = useSession();
  return <Panel title="Your access"><dl className="ent-pairs">
    <dt>Roles</dt><dd>{me?.roles.map(words).join(', ') || 'None'}{me?.scoped.map(grant => `, ${words(grant.role)} for one ${grant.scope}`)}</dd>
    {groupPermissions(me?.permissions ?? []).map(([area, actions]) => <Fragment key={area}><dt>{area}</dt><dd>{actions}</dd></Fragment>)}
    {!me?.permissions.length && <><dt>Permissions</dt><dd>None</dd></>}
  </dl></Panel>;
}
/** `policies.read` and `policies.write` as one line: Policies, read and write. */
export function groupPermissions(permissions: string[]): [string, string][] {
  const areas = new Map<string, string[]>();
  for (const permission of permissions) {
    const [area, action = 'use'] = permission.split('.');
    areas.set(area, [...areas.get(area) ?? [], words(action).toLowerCase()]);
  }
  return [...areas].map(([area, actions]) => [words(area), actions.length > 1 ? `${actions.slice(0, -1).join(', ')} and ${actions[actions.length - 1]}` : actions[0]]);
}

// --- Administration --------------------------------------------------------

function People() {
  const can = useCan();
  const tabs = ([['members', 'Members', 'members.read'], ['teams', 'Teams', 'teams.read'], ['roles', 'Roles', 'roles.read']] as const).filter(([, , permission]) => can(permission) || permission === 'teams.read');
  const [tab, setTab] = useState<string>(tabs[0][0]);
  return (
    <>
      <PageHead title="Members and teams" note="Who belongs to the organization, and what each person may do." />
      {tabs.length > 1 && <Tabs label="Members and teams" value={tab} onChange={setTab} tabs={tabs.map(([id, label]) => ({ id, label }))} />}
      <Parts>{tab === 'members' ? <Members /> : tab === 'roles' ? <Roles /> : <Teams />}</Parts>
    </>
  );
}

function useDevicePolicy(projectPath?: string) {
  const managed = useManaged();
  const [state, setState] = useState<{ data?: DevicePolicy; error: string }>({ error: '' });
  useEffect(() => {
    let current = true;
    native.policy(projectPath).then(data => { if (current) setState({ data, error: '' }); }, e => { if (current) setState({ error: errorMessage(e) }); });
    return () => { current = false; };
  }, [projectPath, managed?.revision, managed?.expired]);
  return state;
}

function Rules({ title, note, sections, projectPath, children }: { title: string; note: string; sections: string[]; projectPath?: string; children?: ReactNode }) {
  const { data, error } = useDevicePolicy(projectPath);
  return (
    <>
      <PageHead title={title} note={note} />
      {error && <Problem text={error} />}
      <Panel title="Rules in force" note={data?.projects.length ? 'Includes the rules of the current project.' : 'If several policies set a rule, the strictest one applies.'}>
        {data ? <EffectiveSettings documents={data.layers} sections={SECTIONS.filter(section => sections.includes(section.id))} /> : !error && <p role="status" className="ent-empty">Loading…</p>}
      </Panel>
      {children}
    </>
  );
}

function ManagedPolicies({ projectPath }: { projectPath?: string }) {
  const managed = useManaged();
  const { data, error } = useDevicePolicy(projectPath);
  return (
    <>
      {managed?.signedIn && <DesktopSession><PolicyAdministration /></DesktopSession>}
      <Panel title="In force on this device" note="The complete result of every policy that applies to you, this device and the current project.">
        {error && <Problem text={error} />}
        {data && <EffectiveSettings documents={data.layers} />}
      </Panel>
    </>
  );
}
function PolicyAdministration() {
  return useCan()('policies.read') ? <Policies /> : <PageHead title="Managed policies" note="Your administrators edit these policies." />;
}

function Upstream() {
  return useCan()('providers.read') ? <Parts><Providers /><Models /></Parts> : null;
}

function Synchronization({ managed }: { managed: ManagedStatus }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sync = async () => {
    setBusy(true);
    setError('');
    try { await native.sync(); } catch (e) { setError(errorMessage(e)); }
    await refreshEnterprise();
    setBusy(false);
  };
  return (
    <>
      <PageHead title="Policy synchronization" note="LM Code stores a signed copy of the policy, so the rules also apply offline.">
        {managed.server && <button type="button" className="primary" disabled={busy || !managed.signedIn} onClick={() => void sync()}>{busy ? 'Synchronizing…' : 'Synchronize now'}</button>}
      </PageHead>
      {(managed.condition.message || managed.warning) && <Problem text={managed.condition.message ?? managed.warning ?? ''} />}
      {error && <Problem text={error} />}
      <Panel>
        <dl className="ent-pairs">
          <dt>Policy revision</dt><dd>{managed.revision}</dd>
          <dt>Last contact</dt><dd>{when(managed.lastSyncAt)}</dd>
          <dt>Works offline until</dt><dd>{managed.validUntil ? when(managed.validUntil) : 'No limit'}{managed.expired && ' (expired, offline limits apply)'}</dd>
          <dt>Last error</dt><dd>{managed.lastError ?? 'None'}</dd>
          <dt>Audit events to send</dt><dd>{count(managed.waitingEvents)}</dd>
          {managed.droppedEvents > 0 && <><dt>Lost audit events</dt><dd><Badge tone="bad">{count(managed.droppedEvents)}</Badge> The storage limit was reached while the device was offline. The gap is reported to your organization.</dd></>}
        </dl>
      </Panel>
      {managed.signedIn && <DesktopSession><DeploymentState /></DesktopSession>}
    </>
  );
}
function DeploymentState() {
  return useCan()('policies.read') ? <Panel title="All devices"><Deployment /></Panel> : null;
}

// --- Security status -------------------------------------------------------

function Security({ managed }: { managed: ManagedStatus }) {
  const [asking, setAsking] = useState(false);
  const { limits } = managed;
  return (
    <>
      <PageHead title="Security status" note="The checks that run on this device before anything is sent." />
      <div className="ent-stats">
        <Stat label="Policy" value={managed.condition.state === 'current' ? 'In force' : 'Blocked'} note={managed.expired ? 'Offline limits apply' : undefined} tone={managed.condition.state === 'current' ? 'plain' : 'bad'} />
        <Stat label="Content inspection" value={limits.contentInspection ? 'On' : 'Off'} note="Checked on this device" />
        <Stat label="Audit events" value={limits.audit ? 'Required' : 'On'} note={`${count(managed.waitingEvents)} waiting to be sent`} />
        <Stat label="Restricted tools" value={Object.keys(limits.tools).length} />
      </div>
      {managed.blockedRequest && (
        <Panel title="Held back" action={<button type="button" className="primary" disabled={!managed.signedIn} onClick={() => setAsking(true)}>Ask for approval</button>}>
          <p>A request was not sent, because it needs an administrator’s approval. {managed.blockedRequest.summary}</p>
        </Panel>
      )}
      <Panel title="What LM Code cannot check"><p>Connected agents such as Claude Code and Codex talk to their own service. LM Code cannot read that traffic, so these agents are blocked while content inspection is on, unless your organization accepts it. The rules control LM Code. They do not isolate other programs on this computer.</p></Panel>
      {managed.signedIn && <DesktopSession><Requests /></DesktopSession>}
      {asking && <FormDialog title="Ask for approval" submit="Send request" onClose={() => setAsking(false)}
        note="Your administrators see the kind of content and your reason. They do not see the content. If they approve, send your message again."
        fields={[{ name: 'reason', label: 'Reason', type: 'area', required: true }]}
        onSubmit={async values => { await native.requestApproval(String(values.reason)); await refreshEnterprise(); }} />}
    </>
  );
}

interface Approval { id: string; kind: string; summary: string; reason: string; status: string; decisionNote: string; decidedByEmail: string | null; createdAt: string }
interface MyBudget { id: string; name: string; hard: boolean; percent: number; endsAt: string }
interface SecurityOverview { days: number; blocked: number; dlp: number; protectedFiles: number; unapprovedAi: number; violations: number; openIncidents: Record<string, number> }

function Requests() {
  const can = useCan();
  const { request: send } = useSession();
  const mine = useLoad<Approval[]>('/v1/approvals?mine=true');
  const budgets = useLoad<MyBudget[]>('/v1/budgets/mine');
  const overview = useLoad<SecurityOverview>(can('audit.read') ? '/v1/security?days=30' : null);
  const [asking, setAsking] = useState<MyBudget | null>(null);
  return (
    <>
      {overview.data && (
        <Panel title="Your organization, last 30 days" note="Open the web console to review events and incidents.">
          <div className="ent-stats">
            <Stat label="Blocked requests" value={count(overview.data.blocked)} />
            <Stat label="Sensitive content" value={count(overview.data.dlp)} />
            <Stat label="Protected files" value={count(overview.data.protectedFiles)} />
            <Stat label="Unapproved AI" value={count(overview.data.unapprovedAi)} />
            <Stat label="Open incidents" value={count(Object.values(overview.data.openIncidents).reduce((sum, n) => sum + n, 0))} />
          </div>
        </Panel>
      )}
      <Panel title="Budgets that apply to you">
        <Load from={budgets}>{rows => (
          <DataTable label="Budgets" rows={rows} rowKey={row => row.id} empty="No budget applies to you." columns={[
            { label: 'Budget', cell: row => row.name },
            { label: 'Used', cell: row => <Badge tone={row.percent >= 100 ? 'bad' : row.percent >= 80 ? 'warn' : 'plain'}>{row.percent}%</Badge>, numeric: true },
            { label: 'Limit', cell: row => row.hard ? 'Stops requests' : 'Warns' },
            { label: 'Renews', cell: row => when(row.endsAt) },
            { label: '', cell: row => <button type="button" className="secondary" onClick={() => setAsking(row)}>Ask for more</button> },
          ]} />
        )}</Load>
      </Panel>
      <Panel title="Your requests">
        <Load from={mine}>{rows => (
          <DataTable label="Requests" rows={rows} rowKey={row => row.id} empty="You have not asked for anything." columns={[
            { label: 'Request', cell: row => <>{row.summary}<small>{row.reason}</small></> },
            { label: 'State', cell: row => <Badge tone={row.status === 'approved' ? 'good' : row.status === 'denied' ? 'bad' : 'plain'}>{words(row.status)}</Badge> },
            { label: 'Answer', cell: row => row.decidedByEmail ? `${row.decidedByEmail}${row.decisionNote && `: ${row.decisionNote}`}` : '—' },
            { label: 'Date', cell: row => when(row.createdAt) },
          ]} />
        )}</Load>
      </Panel>
      {asking && <FormDialog title={`Ask for more: ${asking.name}`} submit="Send request" onClose={() => setAsking(null)}
        fields={[{ name: 'amount', label: 'Extra amount in US dollars', type: 'number', min: 0.01, required: true }, { name: 'reason', label: 'Reason', type: 'area', required: true }]}
        onSubmit={async values => { await send('POST', '/v1/approvals', { kind: 'budget', budgetId: asking.id, extraMicros: Math.round(Number(values.amount) * 1e6), reason: values.reason }); mine.reload(); }} />}
    </>
  );
}

// --- Shared resources ------------------------------------------------------

export const RESOURCE_KINDS: Record<string, string> = {
  skill: 'Skill', prompt: 'Prompt template', standard: 'Coding standard', checklist: 'Review checklist', workflow: 'Workflow', plugin: 'Plugin',
  connector: 'MCP connector', projectTemplate: 'Project template', instructions: 'Organization instructions', agent: 'Agent configuration',
};
/** The text a resource adds to a message, for kinds that are text. */
export function promptText(item: Pick<SharedResource, 'kind' | 'content'>): string | null {
  const { content } = item;
  if (typeof content.text === 'string' && item.kind !== 'skill') return content.text;
  if (item.kind === 'checklist' && Array.isArray(content.items)) return `Review the changes against this checklist:\n${content.items.map(entry => `- ${String(entry)}`).join('\n')}`;
  if (item.kind === 'workflow' && Array.isArray(content.steps)) return `Work through these steps in order:\n${(content.steps as Json[]).map((step, index) => `${index + 1}. ${String(step.prompt)}`).join('\n')}`;
  return null;
}

function Library({ projectPath, onStartInChat }: { projectPath?: string; onStartInChat: (prompt: string) => void }) {
  const managed = useManaged();
  const [items, setItems] = useState<SharedResource[] | null>(null);
  const [accept, setAccept] = useState<SharedResource | null>(null);
  const [view, setView] = useState<SharedResource | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(() => { native.resources().then(setItems, e => setError(errorMessage(e))); }, []);
  useEffect(load, [load, managed?.lastSyncAt]);
  const install = async (item: SharedResource, accepted: string[] | null) => { await native.installResource(item.id, accepted); load(); };
  const act = (action: () => Promise<unknown>) => { setError(''); setNotice(''); action().catch(e => setError(errorMessage(e))); };
  const apply = async (item: SharedResource) => {
    const folder = await open({ directory: true, title: `Add ${item.name} to a folder`, defaultPath: projectPath });
    if (typeof folder !== 'string') return;
    const files = await native.applyTemplate(item.id, folder);
    setNotice(`Added ${files.length} files. Existing files were not changed.`);
  };
  const state = (item: SharedResource) => item.installedVersion === null ? <Badge>{item.mandatory ? 'Required, needs your approval' : 'Available'}</Badge>
    : item.installedVersion < item.version ? <Badge tone="warn">Update needs your approval</Badge> : <Badge tone="good">{item.mandatory ? 'Required' : 'Installed'}</Badge>;
  return (
    <>
      <PageHead title="Shared resources" note="Reviewed and signed by your organization. Skills work with LM Code’s own harness. Connected agents keep receiving your message unchanged." />
      {error && <Problem text={error} />}
      {notice && <p role="status" className="ent-note">{notice}</p>}
      <Panel>
        {items === null ? !error && <p role="status" className="ent-empty">Loading…</p> : (
          <DataTable label="Resources" rows={items} rowKey={row => row.id} search={row => row.name + row.description + RESOURCE_KINDS[row.kind]} empty="Your organization has not shared anything with you yet." onOpen={setView} columns={[
            { label: 'Name', cell: row => row.name, sort: row => row.name },
            { label: 'Type', cell: row => RESOURCE_KINDS[row.kind] ?? row.kind, sort: row => row.kind },
            { label: 'Description', cell: row => row.description },
            { label: 'State', cell: state },
            { label: '', cell: row => <span className="ent-actions">
              {(row.installedVersion === null || row.installedVersion < row.version) && <button type="button" className="secondary" onClick={() => row.capabilities.length ? setAccept(row) : act(() => install(row, []))}>{row.installedVersion === null ? 'Install' : 'Update'}</button>}
              {row.installedVersion !== null && promptText(row) && <button type="button" className="secondary" onClick={() => onStartInChat(promptText(row)!)}>Use in chat</button>}
              {row.installedVersion !== null && row.kind === 'projectTemplate' && <button type="button" className="secondary" onClick={() => act(() => apply(row))}>Add to folder</button>}
              {row.installedVersion !== null && !row.mandatory && <button type="button" className="secondary" onClick={() => act(() => install(row, null))}>Remove</button>}
            </span> },
          ]} />
        )}
      </Panel>
      {managed?.signedIn && <DesktopSession><Shares /></DesktopSession>}
      {view && <Modal title={view.name} wide onClose={() => setView(null)}>
        <p className="ent-note">{RESOURCE_KINDS[view.kind]}, version {view.version}. {view.description}</p>
        {['connector', 'plugin', 'agent'].includes(view.kind) && <p className="ent-note">LM Code does not set this up by itself. Enter these values in Settings.</p>}
        <pre className="ent-pre" tabIndex={0}>{typeof view.content.text === 'string' ? view.content.text : JSON.stringify(view.content, null, 2)}</pre>
        <div className="ent-modal-actions"><button type="button" className="secondary" onClick={() => setView(null)}>Close</button></div>
      </Modal>}
      {accept && <Confirm title={`Allow ${accept.name}?`} action="Allow and install"
        text={<>Version {accept.version} asks for: {accept.capabilities.join(', ')}. Your organization’s rules still apply to each use.</>}
        onConfirm={() => install(accept, accept.capabilities)} onClose={() => setAccept(null)} />}
    </>
  );
}

interface Share { id: string; title: string; ownerId: string; ownerEmail: string; createdAt: string; expiresAt: string; revokedAt: string | null; comments: number }

function Shares() {
  const { me, request: send } = useSession();
  const list = useLoad<Share[]>('/v1/shares');
  const [end, setEnd] = useState<Share | null>(null);
  const [read, setRead] = useState<{ title: string; messages: { role: string; text: string }[] } | null>(null);
  const [error, setError] = useState('');
  const show = async (share: Share) => {
    try {
      const answer = await send<{ payload: { messages?: { role: string; text: string }[]; text?: string } }>('GET', `/v1/shares/${share.id}`);
      setRead({ title: share.title, messages: answer.payload.messages ?? [{ role: 'file', text: answer.payload.text ?? '' }] });
    } catch (e) { setError(message(e)); }
  };
  return (
    <Panel title="Shared threads" note="Comments and reviews are in the web console.">
      {error && <Problem text={error} />}
      <Load from={list}>{rows => (
        <DataTable label="Shared threads" rows={rows} rowKey={row => row.id} search={row => row.title + row.ownerEmail} onOpen={row => void show(row)} empty="Nothing is shared with you. To share a thread, open the command menu and choose “Share with your organization”." columns={[
          { label: 'Title', cell: row => row.title },
          { label: 'From', cell: row => row.ownerId === me?.user.id ? 'You' : row.ownerEmail },
          { label: 'Access ends', cell: row => row.revokedAt ? 'Ended' : when(row.expiresAt) },
          { label: '', cell: row => row.ownerId === me?.user.id && !row.revokedAt && <button type="button" className="secondary" onClick={() => setEnd(row)}>End access</button> },
        ]} />
      )}</Load>
      {read && <Modal title={read.title} wide onClose={() => setRead(null)}>
        {read.messages.map((item, index) => <div key={index}><Badge>{words(item.role)}</Badge><pre className="ent-pre">{item.text}</pre></div>)}
        <div className="ent-modal-actions"><button type="button" className="secondary" onClick={() => setRead(null)}>Close</button></div>
      </Modal>}
      {end && <Confirm title="End access?" action="End access" text="Nobody else can open this copy any more. People may have read or copied it already."
        onConfirm={async () => { await send('DELETE', `/v1/shares/${end.id}`); list.reload(); }} onClose={() => setEnd(null)} />}
    </Panel>
  );
}
