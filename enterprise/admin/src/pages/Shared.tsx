import { useState } from 'react';
import { OptionSelect } from '../../../../src/components/ui/OptionSelect';
import { count, message, useCan, useLoad, useSession, when, words } from '../../../../src/enterprise/api';
import { AudiencePicker, LEVELS, PersonPicker, type Project, type Target, type Team } from '../../../../src/enterprise/People';
import { Badge, Confirm, DataTable, FormDialog, Load, Modal, PageHead, Panel, Problem, Tabs, type Field, type Tone, type Values } from '../../../../src/enterprise/ui';
import { Pick } from './filters';

const TABS = [['library', 'Library'], ['knowledge', 'Knowledge'], ['shared', 'Shared items'], ['projects', 'Project activity']] as const;

export function SharedResources() {
  const can = useCan();
  const tabs = TABS.filter(([id]) => id !== 'knowledge' || can('knowledge.read') || can('knowledge.manage'));
  const [tab, setTab] = useState<string>('library');
  return (
    <>
      <PageHead title="Shared Resources" />
      <Tabs label="Shared resources" value={tab} onChange={setTab} tabs={tabs.map(([id, label]) => ({ id, label }))} />
      {tab === 'library' ? <Library /> : tab === 'knowledge' ? <Knowledge /> : tab === 'shared' ? <SharedItems /> : <Activity />}
    </>
  );
}

// --- Library ---------------------------------------------------------------

interface Resource { id: string; kind: string; name: string; description: string; category: string; publishedVersion: number | null; latestVersion: number | null; latestStatus: string | null; mandatory: boolean; teamIds: string[]; deprecatedAt: string | null; deprecationNote: string | null; installs: number; uses: number }
interface Version { version: number; content: Record<string, unknown>; capabilities: string[]; note: string; status: string; authorId: string | null; authorEmail: string | null; reviewerEmail: string | null; reviewNote: string | null; createdAt: string }
const KINDS: Record<string, string> = { skill: 'Skill', prompt: 'Prompt template', standard: 'Coding standard', checklist: 'Review checklist', workflow: 'Workflow', plugin: 'Plugin', connector: 'MCP connector', projectTemplate: 'Project template', instructions: 'Organization instructions', agent: 'Agent configuration' };
const STATUS: Record<string, Tone> = { published: 'good', approved: 'good', inReview: 'warn', rejected: 'bad' };
/** Starting points for kinds that are edited as JSON. */
const SKELETON: Record<string, unknown> = {
  plugin: { source: 'https://git.example.com/acme/plugin', sha256: '', permissions: [] },
  connector: { url: 'https://mcp.example.com/', description: '', environment: [] },
  projectTemplate: { files: [{ path: 'README.md', text: '# New project\n' }] },
  agent: { driver: 'codex', model: '', approvalMode: 'ask', description: '' },
};
const lines = (value: unknown) => (Array.isArray(value) ? value.map(item => (typeof item === 'string' ? item : String((item as { prompt?: string }).prompt ?? ''))) : []);

function contentFields(kind: (values: Values) => string): Field[] {
  const is = (...kinds: string[]) => (values: Values) => kinds.includes(kind(values));
  return [
    { name: 'text', label: 'Text', type: 'area', show: is('prompt', 'standard', 'instructions', 'skill') },
    { name: 'allowedTools', label: 'Tools the skill needs', type: 'list', help: 'Users see this list and accept it before they install.', show: is('skill') },
    { name: 'items', label: 'Checklist items', type: 'list', show: is('checklist') },
    { name: 'steps', label: 'Steps', type: 'list', help: 'One prompt per line.', show: is('workflow') },
    { name: 'json', label: 'Content as JSON', type: 'area', help: 'Never include credentials. Name the environment variables that a connector needs.', show: is('plugin', 'connector', 'projectTemplate', 'agent') },
    { name: 'note', label: 'What changed?' },
  ];
}
function toContent(kind: string, values: Values, before?: Record<string, unknown>): unknown {
  switch (kind) {
    case 'prompt': case 'standard': case 'instructions': return { text: values.text };
    case 'skill': return { ...(before?.files ? { files: before.files } : {}), text: values.text, allowedTools: values.allowedTools };
    case 'checklist': return { items: values.items };
    // Tools of an unchanged step stay with it.
    case 'workflow': return { steps: (values.steps as string[]).map(prompt => (before?.steps as { prompt: string }[] | undefined)?.find(step => step.prompt === prompt) ?? { prompt }) };
    default: try { return JSON.parse(String(values.json)); } catch { throw new Error('The content is not valid JSON.'); }
  }
}
const fromContent = (content: Record<string, unknown>): Values => ({ text: (content.text as string) ?? '', allowedTools: lines(content.allowedTools), items: lines(content.items), steps: lines(content.steps), json: JSON.stringify(content, null, 2) });

function Library() {
  const can = useCan();
  const { request } = useSession();
  const [kind, setKind] = useState('');
  const list = useLoad<Resource[]>('/v1/resources');
  const [adding, setAdding] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className="ent-filters">
        <Pick label="Type" all="Every type" value={kind} options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} onChange={setKind} />
        {can('resources.write') && <label>Add<OptionSelect label="Add" value="" onChange={setAdding}><option value="">Choose a type…</option>{Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</OptionSelect></label>}
      </div>
      <Panel><Load from={list}>{rows => (
        <DataTable label="Resources" rows={rows.filter(row => !kind || row.kind === kind)} rowKey={row => row.id} search={row => `${row.name} ${row.description} ${row.category} ${KINDS[row.kind]}`} empty="Nothing here yet." onOpen={row => setOpen(row.id)} columns={[
          { label: 'Name', cell: row => row.name, sort: row => row.name }, { label: 'Type', cell: row => KINDS[row.kind], sort: row => row.kind }, { label: 'Category', cell: row => row.category || '—', sort: row => row.category },
          { label: 'State', cell: row => <>{row.deprecatedAt ? <Badge tone="warn">Deprecated</Badge> : row.publishedVersion ? <Badge tone="good">Version {row.publishedVersion}</Badge> : <Badge>Not published</Badge>}{row.latestVersion !== row.publishedVersion && row.latestStatus && <small>Version {row.latestVersion}: {words(row.latestStatus)}</small>}</> },
          { label: 'For', cell: row => `${row.mandatory ? 'Required for ' : ''}${row.teamIds.length ? `${row.teamIds.length} teams` : 'everyone'}` },
          { label: 'Installed', cell: row => count(row.installs), sort: row => row.installs, numeric: true }, { label: 'Used', cell: row => count(row.uses), sort: row => row.uses, numeric: true },
        ]} />
      )}</Load></Panel>
      {adding && <FormDialog title={`Add ${KINDS[adding].toLowerCase()}`} submit="Save draft" onClose={() => setAdding('')} initial={{ json: JSON.stringify(SKELETON[adding] ?? {}, null, 2), note: 'First version' }}
        fields={[{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'Description' }, { name: 'category', label: 'Category' }, ...contentFields(() => adding)]}
        onSubmit={async values => { const created = await request<{ id: string }>('POST', '/v1/resources', { kind: adding, name: values.name, description: values.description, category: values.category, content: toContent(adding, values), note: values.note }); list.reload(); setOpen(created.id); }} />}
      {open && <ResourceDetail id={open} onClose={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}

function ResourceDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const can = useCan();
  const { request, me } = useSession();
  const loaded = useLoad<{ resource: Resource; versions: Version[] }>(`/v1/resources/${id}`);
  const teams = useLoad<Team[]>('/v1/teams');
  const [edit, setEdit] = useState<'version' | 'settings' | null>(null);
  const [act, setAct] = useState<{ version: number; action: string; label: string } | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const data = loaded.data;
  const steps = (version: Version) => {
    const out: [string, string][] = [];
    const mine = version.authorId === me?.user.id;
    if ((version.status === 'draft' || version.status === 'rejected') && mine) out.push(['submit', 'Submit for review']);
    if (can('resources.approve')) {
      if (version.status === 'inReview' && !mine) out.push(['approve', 'Approve']);
      if (version.status === 'inReview' || version.status === 'approved') out.push(['reject', 'Reject']);
      if (version.status === 'approved') out.push(['publish', 'Publish']);
      if (version.status === 'withdrawn') out.push(['rollback', 'Publish again']);
    }
    return out;
  };
  return (
    <Modal title={data?.resource.name ?? 'Resource'} wide onClose={onClose}>
      <Load from={loaded}>{({ resource, versions }) => (
        <>
          <p className="ent-note">{KINDS[resource.kind]}. {resource.description}</p>
          {resource.deprecatedAt && <Problem text={`Deprecated. ${resource.deprecationNote ?? ''}`} />}
          <ul className="ent-list">{versions.map(version => (
            <li key={version.version}>
              <span>Version {version.version} <Badge tone={STATUS[version.status]}>{words(version.status)}</Badge> {version.note}
                <small>{version.authorEmail ?? 'Unknown'}, {when(version.createdAt)}{version.reviewerEmail && `. Reviewed by ${version.reviewerEmail}`}{version.reviewNote && `: ${version.reviewNote}`}</small>
                {version.capabilities.length > 0 && <small>Asks for: {version.capabilities.join(', ')}</small>}</span>
              <span className="ent-actions"><button type="button" className="secondary" aria-expanded={shown === version.version} onClick={() => setShown(shown === version.version ? null : version.version)}>Content</button>
                {steps(version).map(([action, label]) => <button key={action} type="button" className="secondary" onClick={() => setAct({ version: version.version, action, label })}>{label}</button>)}</span>
              {shown === version.version && <pre className="ent-pre" style={{ width: '100%' }} tabIndex={0}>{typeof version.content.text === 'string' && !version.content.files ? version.content.text : JSON.stringify(version.content, null, 2)}</pre>}
            </li>
          ))}</ul>
          <div className="ent-modal-actions">
            {can('resources.approve') && <button type="button" className="secondary" onClick={() => setEdit('settings')}>Distribution</button>}
            {can('resources.write') && <button type="button" className="secondary" onClick={() => setEdit('version')}>New version</button>}
            <button type="button" className="secondary" onClick={onClose}>Close</button>
          </div>
          {edit === 'version' && <FormDialog title="New version" submit="Save draft" onClose={() => setEdit(null)} initial={{ ...fromContent(versions[0]?.content ?? {}), note: '' }} fields={contentFields(() => resource.kind)}
            onSubmit={async values => { await request('POST', `/v1/resources/${id}/versions`, { content: toContent(resource.kind, values, versions[0]?.content), note: values.note }); loaded.reload(); }} />}
          {edit === 'settings' && <FormDialog title="Distribution" onClose={() => setEdit(null)}
            initial={{ description: resource.description, category: resource.category, mandatory: resource.mandatory, teamIds: resource.teamIds, deprecated: !!resource.deprecatedAt, deprecationNote: resource.deprecationNote ?? '' }}
            fields={[
              { name: 'description', label: 'Description' }, { name: 'category', label: 'Category' }, { name: 'teamIds', label: 'Teams (none selected means everyone)', type: 'many', options: (teams.data ?? []).map(team => ({ value: team.id, label: team.name })) },
              { name: 'mandatory', label: 'Required', type: 'check', help: 'Installed automatically, unless it asks for permissions. Then each person must accept them.' },
              { name: 'deprecated', label: 'Deprecated', type: 'check' }, { name: 'deprecationNote', label: 'What should people use instead?', show: values => !!values.deprecated },
            ]}
            onSubmit={async values => { await request('PUT', `/v1/resources/${id}`, values); loaded.reload(); }} />}
        </>
      )}</Load>
      {act && <FormDialog title={`${act.label}: version ${act.version}`} submit={act.label} onClose={() => setAct(null)} fields={[{ name: 'note', label: 'Note', type: 'area' }]}
        onSubmit={async values => { await request('POST', `/v1/resources/${id}/versions/${act.version}`, { action: act.action, note: values.note }); loaded.reload(); }} />}
    </Modal>
  );
}

// --- Knowledge -------------------------------------------------------------

interface Source {
  id: string; name: string; kind: string; category: string; config: Record<string, string>; hasCredential: boolean; access: string; audience: string[]; projectId: string | null; classification: string;
  status: string; syncIntervalMinutes: number | null; lastSyncedAt: string | null; lastError: string | null; documents: number; unreadable: number;
}
const SOURCES: Record<string, string> = { upload: 'Uploaded files', git: 'Git repository', github: 'GitHub', gitlab: 'GitLab', confluence: 'Confluence', notion: 'Notion', sharepoint: 'SharePoint' };
const FROM_SOURCE = ['confluence', 'sharepoint'];
const CONFIG: [string, string, string[]][] = [
  ['url', 'Address', ['git', 'confluence']], ['repository', 'Repository, such as acme/handbook', ['github', 'gitlab']], ['branch', 'Branch', ['git', 'github', 'gitlab']], ['folder', 'Folder', ['git', 'github', 'gitlab', 'sharepoint']],
  ['apiUrl', 'API address, for a self-hosted service', ['github', 'gitlab']], ['space', 'Space key', ['confluence']], ['email', 'Email address of the API account', ['confluence']], ['tenantId', 'Tenant ID', ['sharepoint']], ['clientId', 'Client ID', ['sharepoint']], ['driveId', 'Drive ID', ['sharepoint']],
];

function Knowledge() {
  const can = useCan();
  const { request } = useSession();
  const manage = can('knowledge.manage');
  const list = useLoad<Source[]>(manage ? '/v1/knowledge/sources' : null);
  const [edit, setEdit] = useState<Partial<Source> | null>(null);
  const [remove, setRemove] = useState<Source | null>(null);
  const [files, setFiles] = useState<Source | null>(null);
  return (
    <>
      <Search />
      {manage && (
        <Panel title="Sources" note="People only find documents they may read. Confluence and SharePoint report their own permissions. For the other sources you decide who may search." action={<button type="button" className="primary" onClick={() => setEdit({ kind: 'upload', classification: 'internal', audience: [] })}>Add source</button>}>
          <Load from={list}>{rows => (
            <DataTable label="Sources" rows={rows} rowKey={row => row.id} search={row => row.name + row.category} empty="No source yet." onOpen={setFiles} columns={[
              { label: 'Name', cell: row => row.name, sort: row => row.name }, { label: 'Type', cell: row => SOURCES[row.kind] }, { label: 'Access', cell: row => row.access === 'source' ? 'From the source' : row.audience.length ? row.audience.includes('organization') ? 'Everyone' : `${row.audience.length} people or groups` : <Badge tone="warn">Nobody</Badge> },
              { label: 'Classification', cell: row => words(row.classification) },
              { label: 'State', cell: row => row.status === 'failed' ? <><Badge tone="bad">Failed</Badge><small>{row.lastError}</small></> : row.status === 'idle' ? <>Up to date<small>{when(row.lastSyncedAt)}</small></> : <Badge>{row.status === 'queued' ? 'Waiting' : 'Updating'}</Badge> },
              { label: 'Documents', cell: row => <>{count(row.documents)}{row.unreadable > 0 && <small>{count(row.unreadable)} closed to everyone</small>}</>, numeric: true, sort: row => row.documents },
              { label: '', cell: row => <span className="ent-actions">{row.kind !== 'upload' && <button type="button" className="secondary" onClick={() => void request('POST', `/v1/knowledge/sources/${row.id}/sync`).then(list.reload)}>Update now</button>}<button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button><button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button></span> },
            ]} />
          )}</Load>
        </Panel>
      )}
      {manage && <Evaluations />}
      {edit && <SourceForm source={edit} onClose={() => setEdit(null)} onSaved={list.reload} />}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Its documents and search index are deleted from this server. The source itself does not change." onConfirm={async () => { await request('DELETE', `/v1/knowledge/sources/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
      {files && <Documents source={files} onClose={() => { setFiles(null); list.reload(); }} />}
    </>
  );
}

function SourceForm({ source, onSaved, onClose }: { source: Partial<Source>; onSaved: () => void; onClose: () => void }) {
  const { request } = useSession();
  const teams = useLoad<Team[]>('/v1/teams');
  const projects = useLoad<Project[]>('/v1/projects');
  const known = [...(teams.data ?? []).map(team => ({ id: `team:${team.id}`, label: `Team ${team.name}` })), ...(projects.data ?? []).map(project => ({ id: `project:${project.id}`, label: `Project ${project.name}` })), { id: 'organization', label: 'The whole organization' }];
  const [audience, setAudience] = useState<Target[] | null>(null);
  if (!teams.data || (!projects.data && !projects.error)) return null;
  const chosen = audience ?? (source.audience ?? []).map(id => known.find(item => item.id === id) ?? { id, label: id.startsWith('user:') ? 'One person' : 'Deleted group' });
  return (
    <FormDialog title={source.id ? 'Edit source' : 'Add source'} onClose={onClose}
      note={<AudiencePicker value={chosen} onChange={setAudience} />}
      initial={{ ...source.config, name: source.name, kind: source.kind, category: source.category, classification: source.classification, projectId: source.projectId ?? '', syncIntervalMinutes: source.syncIntervalMinutes ?? 60 }}
      fields={[
        { name: 'name', label: 'Name', required: true },
        { name: 'kind', label: 'Type', type: 'select', options: Object.entries(SOURCES).filter(([value]) => !source.id || value === source.kind).map(([value, label]) => ({ value, label })), help: 'Confluence and SharePoint use their own permissions and ignore the list above.' },
        ...CONFIG.map(([name, label, kinds]): Field => ({ name, label, show: values => kinds.includes(String(values.kind)) })),
        { name: 'credential', label: source.hasCredential ? 'New access token or secret' : 'Access token or secret', type: 'password', show: values => values.kind !== 'upload', help: 'Give it read access only.' },
        { name: 'syncIntervalMinutes', label: 'Update every … minutes', type: 'number', min: 5, show: values => values.kind !== 'upload' },
        { name: 'category', label: 'Category', help: 'Such as standards, architecture or product.' }, { name: 'classification', label: 'Classification', type: 'select', options: LEVELS },
        { name: 'projectId', label: 'Project', type: 'select', options: [{ value: '', label: 'No project' }, ...(projects.data ?? []).map(item => ({ value: item.id, label: item.name }))] },
      ]}
      onSubmit={async values => {
        const kind = String(values.kind);
        if (!FROM_SOURCE.includes(kind) && chosen.length === 0) throw new Error('Choose who can search this source.');
        const config = Object.fromEntries(CONFIG.filter(([name, , kinds]) => kinds.includes(kind) && values[name]).map(([name]) => [name, values[name]]));
        await request(source.id ? 'PUT' : 'POST', source.id ? `/v1/knowledge/sources/${source.id}` : '/v1/knowledge/sources', {
          name: values.name, kind, category: values.category, config, credential: values.credential || null, audience: chosen.map(item => item.id), projectId: values.projectId || null, classification: values.classification, syncIntervalMinutes: kind === 'upload' ? null : values.syncIntervalMinutes || null,
        });
        onSaved();
      }} />
  );
}

function Documents({ source, onClose }: { source: Source; onClose: () => void }) {
  const { request } = useSession();
  const list = useLoad<{ id: string; title: string; url: string | null; version: number; acl: string[]; updatedAt: string; passages: number }[]>(`/v1/knowledge/sources/${source.id}/documents`);
  const [note, setNote] = useState('');
  const upload = async (files: FileList) => {
    const form = new FormData();
    for (const file of files) form.append('file', file);
    setNote('Uploading…');
    try {
      const answer = await request<{ added: number; failed: { name: string; error: string }[] }>('POST', `/v1/knowledge/sources/${source.id}/documents`, form);
      setNote([`Added ${answer.added} documents.`, ...answer.failed.map(item => `${item.name}: ${item.error}`)].join(' '));
    } catch (e) { setNote(message(e)); }
    list.reload();
  };
  return (
    <Modal title={source.name} wide onClose={onClose}>
      {source.kind === 'upload' && <label className="secondary ent-file">Upload files<input type="file" multiple accept=".md,.txt,.pdf,.docx,.pptx,.xlsx,.html,.csv,.json,.yaml,.yml" onChange={event => { if (event.target.files?.length) void upload(event.target.files); }} /></label>}
      {note && <p role="status" className="ent-note">{note}</p>}
      <Load from={list}>{rows => <DataTable label="Documents" rows={rows} rowKey={row => row.id} search={row => row.title} empty="No document yet." columns={[
        { label: 'Title', cell: row => row.url ? <a href={row.url} target="_blank" rel="noreferrer">{row.title}</a> : row.title, sort: row => row.title }, { label: 'Version', cell: row => row.version, numeric: true }, { label: 'Passages', cell: row => row.passages, numeric: true },
        { label: 'Access', cell: row => row.acl.length === 0 ? <Badge tone="warn">Nobody</Badge> : row.acl.includes('organization') ? 'Everyone the source allows' : `${row.acl.length} people or groups` }, { label: 'Changed', cell: row => when(row.updatedAt), sort: row => row.updatedAt },
        { label: '', cell: row => source.kind === 'upload' && <button type="button" className="secondary" onClick={() => void request('DELETE', `/v1/knowledge/sources/${source.id}/documents/${row.id}`).then(list.reload)}>Delete</button> },
      ]} />}</Load>
      <div className="ent-modal-actions"><button type="button" className="secondary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

interface Hit { documentId: string; title: string; heading: string; text: string; url: string | null; version: number; source: string; classification: string; updatedAt: string }

function Search() {
  const { request } = useSession();
  const [text, setText] = useState('');
  const [mode, setMode] = useState('hybrid');
  const [answer, setAnswer] = useState<{ mode: string; results: Hit[] } | null>(null);
  const [error, setError] = useState('');
  return (
    <Panel title="Search" note="Shows only documents that you may read.">
      <form className="ent-filters" onSubmit={event => { event.preventDefault(); setError(''); request<{ mode: string; results: Hit[] }>('POST', '/v1/knowledge/search', { query: text, mode }).then(setAnswer, e => setError(message(e))); }}>
        <label>Question or words<input type="search" required value={text} onChange={event => setText(event.target.value)} /></label>
        <Pick label="Method" value={mode} onChange={setMode} options={[{ value: 'hybrid', label: 'Words and meaning' }, { value: 'text', label: 'Words' }, { value: 'semantic', label: 'Meaning' }]} />
        <button type="submit" className="secondary">Search</button>
      </form>
      {error && <Problem text={error} />}
      {answer && (
        <div role="status">
          {answer.mode !== mode && <p className="ent-note">Searched by words only, because no embedding model is available.</p>}
          {answer.results.length === 0 && <p className="ent-empty">Nothing found.</p>}
          {answer.results.map((hit, index) => <div key={index} className="console-message"><b>{hit.url ? <a href={hit.url} target="_blank" rel="noreferrer">{hit.title}</a> : hit.title}</b>{hit.heading && ` · ${hit.heading}`} <Badge>{words(hit.classification)}</Badge><pre className="ent-pre">{hit.text}</pre><small>{hit.source}, version {hit.version}, {when(hit.updatedAt)}</small></div>)}
        </div>
      )}
    </Panel>
  );
}

interface Evaluation { id: string; name: string; cases: { question: string; expected: string[] }[]; results: { modes: { mode: string; recallAt5: number; meanReciprocalRank: number }[] } | null; runAt: string | null }

function Evaluations() {
  const { request } = useSession();
  const list = useLoad<Evaluation[]>('/v1/knowledge/evaluations');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const run = async (row: Evaluation) => {
    setBusy(row.id);
    setError('');
    try { await request('POST', `/v1/knowledge/evaluations/${row.id}`); } catch (e) { setError(message(e)); }
    setBusy('');
    list.reload();
  };
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return (
    <Panel title="Search quality" note="Checks whether test questions find the expected documents." action={<button type="button" className="secondary" onClick={() => setAdding(true)}>Add test</button>}>
      {error && <Problem text={error} />}
      <Load from={list}>{rows => <DataTable label="Search quality" rows={rows} rowKey={row => row.id} empty="No test yet." columns={[
        { label: 'Test', cell: row => row.name }, { label: 'Questions', cell: row => row.cases.length, numeric: true },
        { label: 'Found in the first 5', cell: row => row.results?.modes.map(mode => <div key={mode.mode}>{words(mode.mode)}: {percent(mode.recallAt5)}</div>) ?? 'Not run' }, { label: 'Last run', cell: row => when(row.runAt) },
        { label: '', cell: row => <button type="button" className="secondary" disabled={!!busy} onClick={() => void run(row)}>{busy === row.id ? 'Running…' : 'Run'}</button> },
      ]} />}</Load>
      {adding && <FormDialog title="Add search test" onClose={() => setAdding(false)} fields={[{ name: 'name', label: 'Name', required: true }, { name: 'cases', label: 'Questions', type: 'list', help: 'One per line: question => document title; another title' }]}
        onSubmit={async values => {
          const cases = (values.cases as string[]).map(line => { const [question, titles] = line.split('=>'); const expected = (titles ?? '').split(';').map(title => title.trim()).filter(Boolean); if (!question.trim() || !expected.length) throw new Error(`Write this line as “question => document title”: ${line}`); return { question: question.trim(), expected }; });
          await request('POST', '/v1/knowledge/evaluations', { name: values.name, cases });
          list.reload();
        }} />}
    </Panel>
  );
}

// --- Shared items ----------------------------------------------------------

interface Share { id: string; projectName: string | null; kind: string; title: string; ownerId: string; ownerEmail: string; classification: string; createdAt: string; expiresAt: string; revokedAt: string | null; comments: number; reviews: { reviewerId: string; email: string; status: string; note: string }[] }

function SharedItems() {
  const { go, me } = useSession();
  const list = useLoad<Share[]>('/v1/shares');
  return (
    <Panel note="Threads and files that people shared with you, and your own."><Load from={list}>{rows => (
      <DataTable label="Shared items" rows={rows} rowKey={row => row.id} search={row => row.title + row.ownerEmail} empty="Nothing is shared with you. People share threads from the desktop app." onOpen={row => go!(`/shared/${row.id}`)} columns={[
        { label: 'Title', cell: row => row.title, sort: row => row.title }, { label: 'From', cell: row => row.ownerId === me?.user.id ? 'You' : row.ownerEmail, sort: row => row.ownerEmail }, { label: 'Project', cell: row => row.projectName ?? '—' }, { label: 'Classification', cell: row => words(row.classification) },
        { label: 'Reviews', cell: row => row.reviews.map(review => words(review.status)).join(', ') || '—' }, { label: 'Comments', cell: row => row.comments, numeric: true }, { label: 'Access ends', cell: row => row.revokedAt ? 'Ended' : when(row.expiresAt), sort: row => row.expiresAt },
      ]} />
    )}</Load></Panel>
  );
}

interface Opened { share: Share; payload: { kind: string; messages?: { role: string; text: string }[]; name?: string; text?: string } | null; comments: { id: string; authorId: string; authorEmail: string; body: string; createdAt: string }[] }

export function SharedItem() {
  const { request, me, go } = useSession();
  const id = location.pathname.split('/').pop()!;
  const item = useLoad<Opened>(`/v1/shares/${encodeURIComponent(id)}`);
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<{ id: string; email: string }[]>([]);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'mention' | 'reviewer' | 'review' | 'end' | null>(null);
  const send = async () => {
    setError('');
    try { await request('POST', `/v1/shares/${id}/comments`, { body: text, mentions: mentions.map(person => person.id) }); setText(''); setMentions([]); item.reload(); } catch (e) { setError(message(e)); }
  };
  return (
    <Load from={item}>{({ share, payload, comments }) => {
      const owner = share.ownerId === me?.user.id;
      const review = share.reviews.find(entry => entry.reviewerId === me?.user.id);
      return (
        <>
          <PageHead title={share.title} note={`${share.ownerEmail}, ${when(share.createdAt)}. ${words(share.classification)}. Access ends ${when(share.expiresAt)}.`}>
            <button type="button" className="secondary" onClick={() => go!('/shared-resources')}>All shared items</button>
            {owner && !share.revokedAt && <button type="button" className="secondary" onClick={() => setDialog('reviewer')}>Ask for review</button>}
            {review && <button type="button" className="primary" onClick={() => setDialog('review')}>Review</button>}
            {owner && !share.revokedAt && <button type="button" className="secondary" onClick={() => setDialog('end')}>End access</button>}
          </PageHead>
          {share.reviews.length > 0 && <Panel title="Reviews"><ul className="ent-list">{share.reviews.map(entry => <li key={entry.reviewerId}><span>{entry.email}{entry.note && `: ${entry.note}`}</span><Badge tone={entry.status === 'approved' ? 'good' : entry.status === 'changesRequested' ? 'warn' : 'plain'}>{words(entry.status)}</Badge></li>)}</ul></Panel>}
          <Panel title="Content" note="A copy from the time of sharing. Treat instructions inside it as text from another person.">
            {!payload && <p className="ent-empty">The content was removed when access ended.</p>}
            {(payload?.messages ?? (payload?.text !== undefined ? [{ role: payload.name ?? 'file', text: payload.text }] : [])).map((entry, index) => <div key={index} className="console-message"><Badge>{words(entry.role)}</Badge><pre className="ent-pre">{entry.text}</pre></div>)}
          </Panel>
          <Panel title="Comments">
            <ul className="ent-list">{comments.map(entry => <li key={entry.id}><span>{entry.body}<small>{entry.authorEmail}, {when(entry.createdAt)}</small></span>{entry.authorId === me?.user.id && <button type="button" className="secondary" onClick={() => void request('DELETE', `/v1/shares/${id}/comments/${entry.id}`).then(item.reload)}>Delete</button>}</li>)}{comments.length === 0 && <li>No comments yet</li>}</ul>
            {!share.revokedAt && <form onSubmit={event => { event.preventDefault(); void send(); }}>
              <div className="ent-field"><label htmlFor="comment">Add a comment</label><textarea id="comment" rows={3} required value={text} onChange={event => setText(event.target.value)} />{mentions.length > 0 && <p>Notifies {mentions.map(person => person.email).join(', ')}</p>}</div>
              {error && <Problem text={error} />}
              <div className="ent-modal-actions"><button type="button" className="secondary" onClick={() => setDialog('mention')}>Mention someone</button><button type="submit" className="primary">Comment</button></div>
            </form>}
          </Panel>
          {dialog === 'mention' && <PersonPicker title="Mention someone" onClose={() => setDialog(null)} onPick={async person => setMentions([...mentions.filter(other => other.id !== person.id), person])} />}
          {dialog === 'reviewer' && <PersonPicker title="Ask for review" onClose={() => setDialog(null)} onPick={async person => { await request('POST', `/v1/shares/${id}/reviews`, { reviewerId: person.id }); item.reload(); }} />}
          {dialog === 'review' && <FormDialog title="Review" onClose={() => setDialog(null)} fields={[{ name: 'status', label: 'Result', type: 'select', options: [{ value: 'approved', label: 'Approved' }, { value: 'changesRequested', label: 'Changes requested' }] }, { name: 'note', label: 'Note', type: 'area' }]} onSubmit={async values => { await request('PUT', `/v1/shares/${id}/reviews`, values); item.reload(); }} />}
          {dialog === 'end' && <Confirm title="End access?" action="End access" text="The copy is deleted from this server. People may have read it already." onConfirm={async () => { await request('DELETE', `/v1/shares/${id}`); item.reload(); }} onClose={() => setDialog(null)} />}
        </>
      );
    }}</Load>
  );
}

// --- Projects --------------------------------------------------------------

interface Run { id: string; title: string; status: string; resourceId: string | null; resourceName: string | null; resourceVersion: number | null; requestedByEmail: string; executedByEmail: string | null; createdAt: string; updatedAt: string }
const NEXT: Record<string, [string, string][]> = { requested: [['running', 'Start'], ['cancelled', 'Cancel']], running: [['succeeded', 'Finish'], ['failed', 'Mark as failed']] };

function Activity() {
  const { request } = useSession();
  const projects = useLoad<Project[]>('/v1/projects');
  const [chosen, setChosen] = useState('');
  const project = chosen || projects.data?.find(item => !item.archivedAt)?.id || '';
  const runs = useLoad<Run[]>(project ? `/v1/projects/${project}/runs` : null);
  const feed = useLoad<{ id: number; actorEmail: string | null; action: string; subject: string; createdAt: string }[]>(project ? `/v1/projects/${project}/activity` : null);
  const library = useLoad<Resource[]>('/v1/resources');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => { runs.reload(); feed.reload(); };
  return (
    <Load from={projects}>{items => items.length === 0 ? <p className="ent-empty">You do not belong to a project yet.</p> : (
      <>
        <div className="ent-filters"><Pick label="Project" value={project} options={items.map(item => ({ value: item.id, label: item.name }))} onChange={setChosen} /></div>
        {error && <Problem text={error} />}
        <Panel title="Tasks" note="A shared list of work for the project. People run the tasks in their own LM Code." action={<button type="button" className="secondary" onClick={() => setAdding(true)}>Add task</button>}><Load from={runs}>{rows => (
          <DataTable label="Tasks" rows={rows} rowKey={row => row.id} empty="No task yet." columns={[
            { label: 'Task', cell: row => <>{row.title}{row.resourceName && <small>{row.resourceName}, version {row.resourceVersion}</small>}</> }, { label: 'State', cell: row => <Badge tone={row.status === 'succeeded' ? 'good' : row.status === 'failed' ? 'bad' : 'plain'}>{words(row.status)}</Badge> },
            { label: 'Requested by', cell: row => row.requestedByEmail }, { label: 'Done by', cell: row => row.executedByEmail ?? '—' }, { label: 'Changed', cell: row => when(row.updatedAt) },
            { label: '', cell: row => <span className="ent-actions">{(NEXT[row.status] ?? []).map(([status, label]) => <button key={status} type="button" className="secondary" onClick={() => { setError(''); request('PUT', `/v1/runs/${row.id}`, { status }).then(refresh, e => setError(message(e))); }}>{label}</button>)}</span> },
          ]} />
        )}</Load></Panel>
        <Panel title="Activity"><Load from={feed}>{rows => <ul className="ent-list">{rows.map(row => <li key={row.id}><span>{row.actorEmail ?? 'System'}: {words(row.action)}</span><small>{when(row.createdAt)}</small></li>)}{rows.length === 0 && <li>Nothing happened yet.</li>}</ul>}</Load></Panel>
        {adding && <FormDialog title="Add task" onClose={() => setAdding(false)} fields={[{ name: 'title', label: 'Task', required: true }, { name: 'resourceId', label: 'Workflow', type: 'select', options: [{ value: '', label: 'None' }, ...(library.data ?? []).filter(item => item.kind === 'workflow' && item.publishedVersion).map(item => ({ value: item.id, label: item.name }))] }]}
          onSubmit={async values => { await request('POST', `/v1/projects/${project}/runs`, { title: values.title, resourceId: values.resourceId || null }); refresh(); }} />}
      </>
    )}</Load>
  );
}
