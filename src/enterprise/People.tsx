import { useState } from 'react';
import { count, query, useCan, useLoad, useSession, when, words } from './api';
import { Badge, Confirm, DataTable, FormDialog, Load, Modal, PageHead, Pager, Panel, Secret, type Field } from './ui';
import { OptionSelect } from '../components/ui/OptionSelect';

export interface Member {
  id: string; email: string; name: string; status: string; source: string;
  createdAt: string; lastSeenAt: string | null; devices: number;
  roles: { id: string; role: string; name: string; scope: string; scopeId: string | null }[];
  teams: { id: string; name: string }[];
}
export interface Page<T> { items: T[]; total: number }
export interface Role { id: string; name: string; description: string; builtin: boolean; permissions: string[]; assigned: number }
export interface Team { id: string; kind: string; parentId: string | null; name: string; description: string; source: string; members: number }
export interface Project {
  id: string; name: string; description: string; teamId: string | null; teamName: string | null; matchers: string[];
  classification: string; costLabel: string | null; archivedAt: string | null; members: number;
}
interface RoleList { roles: Role[]; permissions: { id: string; label: string; scopable: boolean }[] }

const SIZE = 25;
export const LEVELS = ['public', 'internal', 'confidential', 'restricted'].map(value => ({ value, label: words(value) }));

export function Members() {
  const can = useCan();
  const { request } = useSession();
  const [filter, setFilter] = useState({ search: '', status: '', sort: 'email', offset: 0 });
  const list = useLoad<Page<Member>>(`/v1/members${query({ ...filter, limit: SIZE })}`);
  const roles = useLoad<RoleList>(can('roles.read') ? '/v1/roles' : null);
  const [invite, setInvite] = useState(false);
  const [code, setCode] = useState('');
  const [open, setOpen] = useState<Member | null>(null);
  return (
    <>
      <PageHead title="Members" note="People who can use this organization. Access ends at once when you deactivate someone.">
        {can('members.manage') && <button type="button" className="primary" onClick={() => setInvite(true)}>Invite member</button>}
      </PageHead>
      <div className="ent-filters">
        <input type="search" aria-label="Search members" placeholder="Search name or email" value={filter.search}
          onChange={event => setFilter({ ...filter, search: event.target.value, offset: 0 })} />
        <OptionSelect label="Status" value={filter.status} onChange={next => setFilter({ ...filter, status: next, offset: 0 })}>
          <option value="">Every status</option><option value="active">Active</option><option value="invited">Invited</option><option value="deactivated">Deactivated</option>
        </OptionSelect>
        <OptionSelect label="Sort by" value={filter.sort} onChange={next => setFilter({ ...filter, sort: next, offset: 0 })}>
          <option value="email">Email</option><option value="name">Name</option><option value="lastSeen">Last active</option><option value="created">Newest</option>
        </OptionSelect>
      </div>
      <Panel>
        <Load from={list}>{data => (
          <>
            <DataTable label="Members" paged={false} rows={data.items} rowKey={row => row.id} empty="No member matches." onOpen={setOpen} columns={[
              { label: 'Member', cell: row => row.name || row.email },
              { label: 'Email', cell: row => row.email },
              { label: 'Status', cell: row => <Badge tone={row.status === 'active' ? 'good' : row.status === 'deactivated' ? 'bad' : 'plain'}>{words(row.status)}</Badge> },
              { label: 'Roles', cell: row => row.roles.map(role => role.name + (role.scope === 'organization' ? '' : ` (${role.scope})`)).join(', ') || 'None' },
              { label: 'Teams', cell: row => row.teams.map(team => team.name).join(', ') || 'None' },
              { label: 'Last active', cell: row => when(row.lastSeenAt) },
            ]} />
            <Pager offset={filter.offset} size={SIZE} total={data.total} onOffset={offset => setFilter({ ...filter, offset })} />
          </>
        )}</Load>
      </Panel>
      {invite && (
        <FormDialog title="Invite member" submit="Create invitation" onClose={() => setInvite(false)}
          note="You get a one-time code to pass on. LM Code does not send email."
          fields={[
            { name: 'email', label: 'Email', type: 'email', required: true },
            { name: 'name', label: 'Name' },
            { name: 'role', label: 'Role', type: 'select', options: (roles.data?.roles ?? []).map(role => ({ value: role.id, label: role.name })) },
          ]}
          initial={{ role: 'member' }}
          onSubmit={async values => {
            const answer = await request<{ inviteCode: string }>('POST', '/v1/members', { email: values.email, name: values.name, role: values.role });
            setCode(answer.inviteCode);
            list.reload();
          }} />
      )}
      {code && <Secret title="Invitation code" note="Pass this code to the new member over a safe channel. It works once and is not shown again." value={code} onClose={() => setCode('')} />}
      {open && <MemberDetail member={open} roles={roles.data?.roles ?? []} onClose={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}

interface Access { grants: unknown; history: { role: string; roleName: string | null; scope: string; change: string; changedByEmail: string | null; changedAt: string }[] }

function MemberDetail({ member, roles, onClose }: { member: Member; roles: Role[]; onClose: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const [assigned, setAssigned] = useState(member.roles);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<'status' | 'sessions' | null>(null);
  const access = useLoad<Access>(can('roles.read') ? `/v1/members/${member.id}/access` : null);
  const teams = useLoad<Team[]>(can('teams.read') ? '/v1/teams' : null);
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const active = member.status !== 'deactivated';
  return (
    <Modal title={member.name || member.email} wide onClose={onClose}>
      <dl className="ent-pairs">
        <dt>Email</dt><dd>{member.email}</dd>
        <dt>Added by</dt><dd>{words(member.source)}, {when(member.createdAt)}</dd>
        <dt>Devices</dt><dd>{member.devices}</dd>
      </dl>
      <Panel title="Roles" action={can('roles.assign') && <button type="button" className="secondary" onClick={() => setAdding(true)}>Add role</button>}>
        <ul className="ent-list">
          {assigned.map(role => (
            <li key={role.id}>
              <span>{role.name} <Badge>{role.scope}</Badge></span>
              {can('roles.assign') && <button type="button" className="secondary" onClick={async () => {
                await request('DELETE', `/v1/members/${member.id}/roles/${role.id}`);
                setAssigned(assigned.filter(item => item.id !== role.id));
                access.reload();
              }}>Remove</button>}
            </li>
          ))}
          {assigned.length === 0 && <li>No role</li>}
        </ul>
      </Panel>
      {access.data && access.data.history.length > 0 && (
        <Panel title="Role history">
          <ul className="ent-list">
            {access.data.history.slice(0, 10).map((item, index) => (
              <li key={index}><span>{words(item.change)}: {item.roleName ?? words(item.role)} ({item.scope})</span><span>{item.changedByEmail ?? 'System'}, {when(item.changedAt)}</span></li>
            ))}
          </ul>
        </Panel>
      )}
      <div className="ent-modal-actions">
        {can('members.manage') && active && <button type="button" className="secondary" onClick={() => setConfirm('sessions')}>End all sessions</button>}
        {can('members.manage') && <button type="button" className={active ? 'primary ent-danger' : 'secondary'} onClick={() => setConfirm('status')}>{active ? 'Deactivate' : 'Reactivate'}</button>}
        <button type="button" className="secondary" onClick={onClose}>Close</button>
      </div>
      {adding && (
        <FormDialog title="Add role" onClose={() => setAdding(false)} submit="Add role"
          fields={[
            { name: 'role', label: 'Role', type: 'select', options: roles.map(role => ({ value: role.id, label: role.name })) },
            { name: 'scope', label: 'Applies to', type: 'select', options: [{ value: 'organization', label: 'The whole organization' }, { value: 'team', label: 'One team' }, { value: 'project', label: 'One project' }] },
            { name: 'teamId', label: 'Team', type: 'select', show: values => values.scope === 'team', options: (teams.data ?? []).map(team => ({ value: team.id, label: team.name })) },
            { name: 'projectId', label: 'Project', type: 'select', show: values => values.scope === 'project', options: (projects.data ?? []).map(project => ({ value: project.id, label: project.name })) },
          ]}
          onSubmit={async values => {
            await request('POST', `/v1/members/${member.id}/roles`, {
              role: values.role,
              teamId: values.scope === 'team' ? values.teamId : null,
              projectId: values.scope === 'project' ? values.projectId : null,
            });
            onClose();
          }} />
      )}
      {confirm === 'status' && (
        <Confirm title={active ? 'Deactivate this member?' : 'Reactivate this member?'} action={active ? 'Deactivate' : 'Reactivate'}
          text={active ? `${member.email} loses access at once, on every device.` : `${member.email} can sign in again.`}
          onConfirm={async () => { await request('PUT', `/v1/members/${member.id}`, { active: !active }); onClose(); }}
          onClose={() => setConfirm(null)} />
      )}
      {confirm === 'sessions' && (
        <Confirm title="End all sessions?" action="End sessions" text={`${member.email} has to sign in again on every device and in the console.`}
          onConfirm={() => request('DELETE', `/v1/members/${member.id}/sessions`)} onClose={() => setConfirm(null)} />
      )}
    </Modal>
  );
}

const TEAM_FIELDS = (teams: Team[]): Field[] => [
  { name: 'name', label: 'Name', required: true },
  { name: 'description', label: 'Description' },
  { name: 'department', label: 'This is a department', type: 'check', help: 'Policies and budgets for a department also cover its teams.' },
  { name: 'parentId', label: 'Belongs to', type: 'select', options: [{ value: '', label: 'Nothing' }, ...teams.filter(team => team.kind === 'department').map(team => ({ value: team.id, label: team.name }))] },
];

export function Teams() {
  const can = useCan();
  const { request } = useSession();
  const teams = useLoad<Team[]>('/v1/teams');
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const [team, setTeam] = useState<Partial<Team> | null>(null);
  const [project, setProject] = useState<Partial<Project> | null>(null);
  const [group, setGroup] = useState<{ kind: 'teams' | 'projects'; id: string; name: string; managed: boolean } | null>(null);
  const [remove, setRemove] = useState<Team | null>(null);
  const all = teams.data ?? [];
  return (
    <>
      <PageHead title="Teams" note="Teams, departments and projects decide which policies, budgets and shared content apply.">
        {can('teams.manage') && <button type="button" className="primary" onClick={() => setTeam({})}>Add team</button>}
        {can('projects.manage') && <button type="button" className="secondary" onClick={() => setProject({})}>Add project</button>}
      </PageHead>
      <Panel title="Teams and departments">
        <Load from={teams}>{rows => (
          <DataTable label="Teams" rows={rows} rowKey={row => row.id} search={row => row.name + row.description} empty="No team yet."
            onOpen={row => setGroup({ kind: 'teams', id: row.id, name: row.name, managed: row.source !== 'manual' })}
            columns={[
              { label: 'Name', cell: row => row.name, sort: row => row.name },
              { label: 'Type', cell: row => words(row.kind), sort: row => row.kind },
              { label: 'Belongs to', cell: row => rows.find(item => item.id === row.parentId)?.name ?? '—' },
              { label: 'Source', cell: row => row.source === 'scim' ? 'Identity provider' : 'LM Code' },
              { label: 'Members', cell: row => count(row.members), sort: row => row.members, numeric: true },
              { label: '', cell: row => can('teams.manage') && row.source !== 'scim' && <span className="ent-actions">
                <button type="button" className="secondary" onClick={() => setTeam(row)}>Edit</button>
                <button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button>
              </span> },
            ]} />
        )}</Load>
      </Panel>
      {can('projects.read') && (
        <Panel title="Projects" note="LM Code recognizes a project by its Git address or folder. Its rules then apply on every device.">
          <Load from={projects}>{rows => (
            <DataTable label="Projects" rows={rows} rowKey={row => row.id} search={row => row.name + row.matchers.join(' ')} empty="No project yet."
              onOpen={row => setGroup({ kind: 'projects', id: row.id, name: row.name, managed: false })}
              columns={[
                { label: 'Name', cell: row => <>{row.name}{row.archivedAt && <> <Badge>Archived</Badge></>}</>, sort: row => row.name },
                { label: 'Recognized by', cell: row => row.matchers.join(', ') || <Badge tone="warn">Not recognized on devices</Badge> },
                { label: 'Classification', cell: row => words(row.classification), sort: row => LEVELS.findIndex(level => level.value === row.classification) },
                { label: 'Team', cell: row => row.teamName ?? '—' },
                { label: 'Members', cell: row => count(row.members), sort: row => row.members, numeric: true },
                { label: '', cell: row => can('projects.manage') && <button type="button" className="secondary" onClick={() => setProject(row)}>Edit</button> },
              ]} />
          )}</Load>
        </Panel>
      )}
      {team && (
        <FormDialog title={team.id ? 'Edit team' : 'Add team'} fields={TEAM_FIELDS(all.filter(item => item.id !== team.id))} onClose={() => setTeam(null)}
          initial={{ name: team.name, description: team.description, department: team.kind === 'department', parentId: team.parentId ?? '' }}
          onSubmit={async values => {
            const body = { name: values.name, description: values.description, department: values.department, parentId: values.parentId || null };
            await request(team.id ? 'PUT' : 'POST', team.id ? `/v1/teams/${team.id}` : '/v1/teams', body);
            teams.reload();
          }} />
      )}
      {project && (
        <FormDialog title={project.id ? 'Edit project' : 'Add project'} onClose={() => setProject(null)}
          fields={[
            { name: 'name', label: 'Name', required: true },
            { name: 'description', label: 'Description' },
            { name: 'matchers', label: 'Git addresses or folders', type: 'list', help: 'For example github.com/acme/payments or **/payments. A folder can be renamed by its user, so a Git address is more reliable.' },
            { name: 'classification', label: 'Classification', type: 'select', options: LEVELS },
            { name: 'teamId', label: 'Team', type: 'select', options: [{ value: '', label: 'No team' }, ...all.map(item => ({ value: item.id, label: item.name }))] },
            { name: 'costLabel', label: 'Cost label', help: 'Groups spending in reports.' },
            { name: 'archived', label: 'Archived', type: 'check', show: () => !!project.id },
          ]}
          initial={{ ...project, classification: project.classification ?? 'internal', teamId: project.teamId ?? '', costLabel: project.costLabel ?? '', archived: !!project.archivedAt }}
          onSubmit={async values => {
            await request(project.id ? 'PUT' : 'POST', project.id ? `/v1/projects/${project.id}` : '/v1/projects', {
              name: values.name, description: values.description, matchers: values.matchers, classification: values.classification,
              teamId: values.teamId || null, costLabel: values.costLabel || null, archived: !!values.archived,
            });
            projects.reload();
          }} />
      )}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Its policy assignments, budgets and roles stop applying. Its members keep their accounts."
        onConfirm={async () => { await request('DELETE', `/v1/teams/${remove.id}`); teams.reload(); }} onClose={() => setRemove(null)} />}
      {group && <GroupMembers group={group} onClose={() => { setGroup(null); teams.reload(); projects.reload(); }} />}
    </>
  );
}

interface Person { id: string; email: string; name: string; role: string | null }

function GroupMembers({ group, onClose }: { group: { kind: 'teams' | 'projects'; id: string; name: string; managed: boolean }; onClose: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const people = useLoad<Person[]>(`/v1/${group.kind}/${group.id}/members`);
  const [adding, setAdding] = useState(false);
  const editable = can(group.kind === 'teams' ? 'teams.manage' : 'projects.manage') && !group.managed;
  return (
    <Modal title={group.name} wide onClose={onClose}>
      {group.managed && <p className="ent-note">Your identity provider manages the members of this team.</p>}
      <Load from={people}>{rows => (
        <ul className="ent-list">
          {rows.map(person => (
            <li key={person.id}>
              <span>{person.name || person.email} <small>{person.email}</small> {person.role && <Badge>{words(person.role)}</Badge>}</span>
              {editable && <button type="button" className="secondary" onClick={async () => { await request('DELETE', `/v1/${group.kind}/${group.id}/members/${person.id}`); people.reload(); }}>Remove</button>}
            </li>
          ))}
          {rows.length === 0 && <li>No members yet</li>}
        </ul>
      )}</Load>
      <div className="ent-modal-actions">
        {editable && <button type="button" className="primary" onClick={() => setAdding(true)}>Add member</button>}
        <button type="button" className="secondary" onClick={onClose}>Close</button>
      </div>
      {adding && <PersonPicker title={`Add to ${group.name}`} onClose={() => setAdding(false)}
        roles={group.kind === 'projects' ? [{ value: 'viewer', label: 'Viewer' }, { value: 'member', label: 'Member' }, { value: 'manager', label: 'Manager' }] : undefined}
        onPick={async (person, role) => {
          await request('PUT', `/v1/${group.kind}/${group.id}/members/${person.id}`, role ? { role } : undefined);
          people.reload();
        }} />}
    </Modal>
  );
}

/** Finds one person in the directory. */
export function PersonPicker({ title, roles, onPick, onClose }: {
  title: string; roles?: { value: string; label: string }[];
  onPick: (person: { id: string; email: string; name: string }, role?: string) => Promise<unknown>; onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [role, setRole] = useState(roles?.[1]?.value);
  const [error, setError] = useState('');
  const found = useLoad<{ id: string; email: string; name: string }[]>(`/v1/directory${query({ search })}`);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="ent-filters">
        <input type="search" aria-label="Search people" placeholder="Search name or email" autoFocus value={search} onChange={event => setSearch(event.target.value)} />
        {roles && <OptionSelect label="Role in the project" value={role ?? ''} onChange={next => setRole(next)}>{roles.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</OptionSelect>}
      </div>
      {error && <p role="alert" className="ent-problem">{error}</p>}
      <Load from={found}>{rows => (
        <ul className="ent-list">
          {rows.map(person => (
            <li key={person.id}><span>{person.name || person.email} <small>{person.email}</small></span>
              <button type="button" className="secondary" onClick={() => onPick(person, role).then(onClose, e => setError(e instanceof Error ? e.message : String(e)))}>Choose</button></li>
          ))}
          {rows.length === 0 && <li>Nobody matches.</li>}
        </ul>
      )}</Load>
      <div className="ent-modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}

export interface Target { id: string; label: string }

/** People, teams and projects that may open something. */
export function AudiencePicker({ value, onChange, everyone = true }: { value: Target[]; onChange: (value: Target[]) => void; everyone?: boolean }) {
  const teams = useLoad<Team[]>('/v1/teams');
  const projects = useLoad<Project[]>('/v1/projects');
  const [person, setPerson] = useState(false);
  const add = (target: Target) => { if (!value.some(item => item.id === target.id)) onChange([...value, target]); };
  const groups = [
    ...(everyone ? [{ id: 'organization', label: 'The whole organization' }] : []),
    ...(teams.data ?? []).map(team => ({ id: `team:${team.id}`, label: `Team ${team.name}` })),
    ...(projects.data ?? []).filter(project => !project.archivedAt).map(project => ({ id: `project:${project.id}`, label: `Project ${project.name}` })),
  ].filter(group => !value.some(item => item.id === group.id));
  return (
    <fieldset className="ent-field">
      <legend>Who can open it</legend>
      {value.length > 0 && <ul className="ent-list">{value.map(item => (
        <li key={item.id}><span>{item.label}</span><button type="button" className="secondary" aria-label={`Remove ${item.label}`} onClick={() => onChange(value.filter(other => other.id !== item.id))}>Remove</button></li>
      ))}</ul>}
      <div className="ent-actions">
        <button type="button" className="secondary" onClick={() => setPerson(true)}>Add person</button>
        <OptionSelect label="Add a group" value="" onChange={next => { const found = groups.find(group => group.id === next); if (found) add(found); }}>
          <option value="">Add a group…</option>{groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
        </OptionSelect>
      </div>
      {person && <PersonPicker title="Add person" onClose={() => setPerson(false)} onPick={async found => add({ id: `user:${found.id}`, label: found.email })} />}
    </fieldset>
  );
}

export function Roles() {
  const can = useCan();
  const { request } = useSession();
  const list = useLoad<RoleList>('/v1/roles');
  const [edit, setEdit] = useState<Partial<Role> | null>(null);
  const [remove, setRemove] = useState<Role | null>(null);
  return (
    <>
      <PageHead title="Roles" note="A role is a set of permissions. You can only grant permissions you have yourself.">
        {can('roles.manage') && <button type="button" className="primary" onClick={() => setEdit({ permissions: [] })}>Add role</button>}
      </PageHead>
      <Panel>
        <Load from={list}>{data => (
          <DataTable label="Roles" rows={data.roles} rowKey={row => row.id} search={row => row.name + row.description} empty="No role."
            onOpen={setEdit}
            columns={[
              { label: 'Role', cell: row => row.name, sort: row => row.name },
              { label: 'Description', cell: row => row.description },
              { label: 'Type', cell: row => row.builtin ? 'Built in' : 'Custom', sort: row => String(row.builtin) },
              { label: 'Permissions', cell: row => row.permissions.length, sort: row => row.permissions.length, numeric: true },
              { label: 'Assigned', cell: row => count(row.assigned), sort: row => row.assigned, numeric: true },
              { label: '', cell: row => !row.builtin && can('roles.manage') && <button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button> },
            ]} />
        )}</Load>
      </Panel>
      {edit?.builtin && (
        <Modal title={edit.name ?? ''} onClose={() => setEdit(null)}>
          <p className="ent-note">{edit.description} Built-in roles cannot be changed.</p>
          <ul className="ent-list">{edit.permissions?.map(id => <li key={id}>{list.data?.permissions.find(item => item.id === id)?.label ?? id}</li>)}</ul>
          <div className="ent-modal-actions"><button type="button" className="secondary" onClick={() => setEdit(null)}>Close</button></div>
        </Modal>
      )}
      {edit && !edit.builtin && (
        <FormDialog title={edit.id ? 'Edit role' : 'Add role'} onClose={() => setEdit(null)}
          fields={[
            { name: 'name', label: 'Name', required: true },
            { name: 'description', label: 'Description' },
            { name: 'permissions', label: 'Permissions', type: 'many', options: (list.data?.permissions ?? []).map(item => ({ value: item.id, label: item.label })) },
          ]}
          initial={{ name: edit.name, description: edit.description, permissions: edit.permissions }}
          onSubmit={async values => {
            await request(edit.id ? 'PUT' : 'POST', edit.id ? `/v1/roles/${edit.id}` : '/v1/roles', values);
            list.reload();
          }} />
      )}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text={`${remove.assigned} assignments of this role end at once.`}
        onConfirm={async () => { await request('DELETE', `/v1/roles/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
    </>
  );
}

export interface Device {
  id: string; name: string; platform: string; osVersion: string; appVersion: string; osManaged: boolean; userEmail: string;
  enrolledAt: string; lastSeenAt: string; revokedAt: string | null; policyRevision: number | null; policyStatus: string;
  policyError: string | null; policyReportedAt: string | null; auditBacklog: number; upToDate: boolean;
}

export function Devices() {
  const can = useCan();
  const { request } = useSession();
  const [filter, setFilter] = useState({ search: '', status: '', offset: 0 });
  const list = useLoad<Page<Device>>(`/v1/devices${query({ ...filter, limit: SIZE })}`);
  const [open, setOpen] = useState<Device | null>(null);
  const [revoke, setRevoke] = useState<Device | null>(null);
  return (
    <>
      <PageHead title="Devices" note="Computers that joined this organization. A revoked device blocks AI use the next time it contacts the server." />
      <div className="ent-filters">
        <input type="search" aria-label="Search devices" placeholder="Search device or user" value={filter.search} onChange={event => setFilter({ ...filter, search: event.target.value, offset: 0 })} />
        <OptionSelect label="Status" value={filter.status} onChange={next => setFilter({ ...filter, status: next, offset: 0 })}>
          <option value="">Every device</option><option value="active">Active</option><option value="outdated">Policy out of date</option><option value="failed">Policy failed</option><option value="revoked">Revoked</option>
        </OptionSelect>
      </div>
      <Panel>
        <Load from={list}>{data => (
          <>
            <DataTable label="Devices" paged={false} rows={data.items} rowKey={row => row.id} empty="No device matches." onOpen={setOpen} columns={[
              { label: 'Device', cell: row => row.name },
              { label: 'User', cell: row => row.userEmail },
              { label: 'System', cell: row => `${words(row.platform)} ${row.osVersion}`.trim() },
              { label: 'Policy', cell: row => row.revokedAt ? <Badge tone="bad">Revoked</Badge> : row.policyStatus === 'failed' ? <Badge tone="bad">Failed</Badge> : row.upToDate ? <Badge tone="good">Up to date</Badge> : <Badge tone="warn">Waiting</Badge> },
              { label: 'Last seen', cell: row => when(row.lastSeenAt) },
              { label: '', cell: row => can('devices.manage') && !row.revokedAt && <button type="button" className="secondary" onClick={() => setRevoke(row)}>Revoke</button> },
            ]} />
            <Pager offset={filter.offset} size={SIZE} total={data.total} onOffset={offset => setFilter({ ...filter, offset })} />
          </>
        )}</Load>
      </Panel>
      {open && (
        <Modal title={open.name} onClose={() => setOpen(null)}>
          <dl className="ent-pairs">
            <dt>User</dt><dd>{open.userEmail}</dd>
            <dt>LM Code</dt><dd>{open.appVersion || 'Unknown'}</dd>
            <dt>Joined</dt><dd>{when(open.enrolledAt)}</dd>
            <dt>Managed by</dt><dd>{open.osManaged ? 'A file an administrator placed on the device' : 'The user’s sign-in'}</dd>
            <dt>Policy revision</dt><dd>{open.policyRevision ?? 'Not reported'}{open.policyReportedAt && `, ${when(open.policyReportedAt)}`}</dd>
            {open.policyError && <><dt>Policy error</dt><dd>{open.policyError}</dd></>}
            <dt>Waiting audit events</dt><dd>{count(open.auditBacklog)}</dd>
          </dl>
          <div className="ent-modal-actions"><button type="button" className="secondary" onClick={() => setOpen(null)}>Close</button></div>
        </Modal>
      )}
      {revoke && <Confirm title={`Revoke ${revoke.name}?`} action="Revoke" text={`${revoke.userEmail} has to join again with this computer. While it is offline, its stored policy stays in force until it expires.`}
        onConfirm={async () => { await request('DELETE', `/v1/devices/${revoke.id}`); list.reload(); }} onClose={() => setRevoke(null)} />}
    </>
  );
}
