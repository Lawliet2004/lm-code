import { useEffect, useId, useState } from 'react';
import { message, useCan, useLoad, useSession, when } from './api';
import { Badge, Confirm, FormDialog, Load, Modal, PageHead, Panel, Problem, Tabs, download } from './ui';
import { OptionSelect } from '../components/ui/OptionSelect';
import { SECTIONS, read, settingLabel, valueLabel, write, type Json, type Option, type Setting } from './policyFields';
import type { Device, Member, Page, Project, Team } from './People';

export interface Assignment { scope: string; scopeId: string | null; name?: string | null }
export interface Policy {
  id: string; name: string; description: string; publishedVersion: number | null; latestVersion: number | null;
  archivedAt: string | null; updatedAt: string | null; assignments: Assignment[];
}
interface Version {
  version: number; note: string; authorEmail: string | null; createdAt: string; publishedAt: string | null;
  publishedByEmail: string | null; restoredFrom: number | null; document: Json;
}
export interface Review {
  valid: boolean;
  problems: { setting: string; message: string }[];
  conflicts?: { severity: string; setting: string; message: string; policies: string[] }[];
  changes?: { setting: string; before: unknown; after: unknown }[];
}

function Choice({ id, label, value, options, unset, onChange }: { id?: string; label: string; value: unknown; options: Option[]; unset?: boolean; onChange: (value: string | undefined) => void }) {
  return (
    <OptionSelect id={id} label={label} value={(value as string | undefined) ?? ''} onChange={next => onChange(next || undefined)}>
      {unset && <option value="">Not set</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </OptionSelect>
  );
}

function Lines({ id, value, onChange }: { id: string; value: string[]; onChange: (value: string[]) => void }) {
  const [text, setText] = useState(value.join('\n'));
  return <textarea id={id} rows={3} placeholder="One entry per line" value={text} onChange={event => {
    setText(event.target.value);
    onChange(event.target.value.split('\n').map(line => line.trim()).filter(Boolean));
  }} />;
}

export function SettingInput({ setting, value, onChange }: { setting: Setting; value: unknown; onChange: (value: unknown) => void }) {
  const id = useId();
  const help = setting.help && <p>{setting.help}</p>;
  switch (setting.kind) {
    case 'choice':
      return <div className="ent-field"><label htmlFor={id}>{setting.label}</label><Choice id={id} label={setting.label} value={value} options={setting.options!} unset onChange={onChange} />{help}</div>;
    case 'number':
      return <div className="ent-field"><label htmlFor={id}>{setting.label}</label><input id={id} type="number" min={1} step={1} placeholder="Not set" value={(value as number | undefined) ?? ''}
        onChange={event => onChange(event.target.value === '' ? undefined : event.target.valueAsNumber)} />{help}</div>;
    case 'text':
      return <div className="ent-field"><label htmlFor={id}>{setting.label}</label><input id={id} placeholder="Not set" value={(value as string | undefined) ?? ''} onChange={event => onChange(event.target.value.trim() || undefined)} />{help}</div>;
    case 'flag':
      return <div className="ent-field ent-check"><input id={id} type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked || undefined)} /><label htmlFor={id}>{setting.label}</label>{help}</div>;
    case 'list':
      return <div className="ent-field"><label htmlFor={id}>{setting.label}</label><Lines id={id} value={(value as string[] | undefined) ?? []} onChange={lines => onChange(lines.length ? lines : undefined)} />{help}</div>;
    case 'allowlist': {
      const on = Array.isArray(value);
      return (
        <div className="ent-field">
          <label><input type="checkbox" checked={on} onChange={event => onChange(event.target.checked ? [] : undefined)} /> {setting.label}: only these</label>
          {on && <Lines id={id} value={value as string[]} onChange={onChange} />}
          {on && (value as string[]).length === 0 && <p role="status">The list is empty, so nothing is allowed.</p>}
          {help}
        </div>
      );
    }
    case 'map': {
      const map = (value as Json | undefined) ?? {};
      return (
        <fieldset className="ent-field ent-wide">
          <legend>{setting.label}</legend>{help}
          <div className="ent-map">
            {setting.keys!.map(key => (
              <label key={key.value}><span>{key.label}</span>
                <Choice label={key.label} value={map[key.value]} options={setting.options!} unset onChange={next => {
                  const copy = write(map, key.value, next);
                  onChange(Object.keys(copy).length ? copy : undefined);
                }} />
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case 'rows': {
      const rows = (value as Json[] | undefined) ?? [];
      const change = (next: Json[]) => onChange(next.length ? next : undefined);
      const blank = Object.fromEntries(setting.columns!.filter(column => !column.optional).map(column => [column.key, column.options?.[column.options.length - 1].value ?? '']));
      return (
        <fieldset className="ent-field ent-wide">
          <legend>{setting.label}</legend>{help}
          {rows.map((row, index) => (
            <div className="ent-rule" key={index}>
              {setting.columns!.map(column => {
                const set = (next: string | undefined) => change(rows.map((item, at) => (at === index ? write(item, column.key, next) : item)));
                return column.options
                  ? <Choice key={column.key} label={column.label} value={row[column.key]} options={column.options} unset={column.optional} onChange={set} />
                  : <input key={column.key} aria-label={column.label} placeholder={column.label} value={(row[column.key] as string | undefined) ?? ''} onChange={event => set(event.target.value)} />;
              })}
              <button type="button" className="secondary" onClick={() => change(rows.filter((_, at) => at !== index))}>Remove</button>
            </div>
          ))}
          <div><button type="button" className="secondary" onClick={() => change([...rows, blank])}>Add rule</button></div>
        </fieldset>
      );
    }
  }
}

export function Changes({ changes }: { changes: NonNullable<Review['changes']> }) {
  if (!changes.length) return <p className="ent-empty">No difference from the published version.</p>;
  return (
    <div className="ent-table-wrap" tabIndex={0} role="region" aria-label="Changes">
      <table className="ent-table">
        <thead><tr><th scope="col">Setting</th><th scope="col">Published</th><th scope="col">This version</th></tr></thead>
        <tbody>{changes.map(change => <tr key={change.setting}><td>{settingLabel(change.setting)}</td><td>{valueLabel(change.before)}</td><td>{valueLabel(change.after)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

export function Conflicts({ review }: { review: Review }) {
  const problems = review.problems ?? [];
  const conflicts = review.conflicts ?? [];
  if (!problems.length && !conflicts.length) return <p className="ent-empty">No problem found.</p>;
  return (
    <ul className="ent-list">
      {problems.map((problem, index) => <li key={`p${index}`}><span><Badge tone="bad">Not valid</Badge> {settingLabel(problem.setting)}: {problem.message}</span></li>)}
      {conflicts.map((conflict, index) => (
        <li key={`c${index}`}><span><Badge tone={conflict.severity === 'error' ? 'bad' : 'warn'}>{conflict.severity === 'error' ? 'Conflict' : 'Check this'}</Badge> {conflict.message}</span><small>{conflict.policies.join(', ')}</small></li>
      ))}
    </ul>
  );
}

const EMPTY: Json = { schema: 'lmcode.policy/1' };

/** Edit, compare, publish, assign and roll back one policy. */
export function PolicyEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const loaded = useLoad<{ policy: Policy; versions: Version[] }>(`/v1/policies/${id}`);
  const [draft, setDraft] = useState<Json | null>(null);
  const [text, setText] = useState('');
  const [tab, setTab] = useState<string>(SECTIONS[0].id);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'save' | 'publish' | 'assign' | 'details' | 'archive' | null>(null);
  const [rollback, setRollback] = useState<Version | null>(null);
  const [revision, setRevision] = useState(0);
  const latest = loaded.data?.versions[0];
  const document = draft ?? latest?.document ?? EMPTY;
  const writable = can('policies.write');
  const publishable = can('policies.publish');

  // Validate after a short pause, against the other policies that apply.
  useEffect(() => {
    if (!loaded.data) return;
    let current = true;
    const timer = setTimeout(() => {
      request<Review>('POST', '/v1/policy/validate', { document, policyId: id, compare: true }).then(
        result => { if (current) { setReview(result); setError(''); } },
        e => { if (current) setError(message(e)); },
      );
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [document, id, loaded.data, request]);

  const change = (next: Json) => { setDraft(next); setReview(null); };
  const openJson = () => { setText(JSON.stringify(document, null, 2)); setTab('json'); };
  const importFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as Json;
      // An exported policy, or a bare document.
      change((parsed.document as Json | undefined) ?? parsed);
      setRevision(n => n + 1);
      setTab(SECTIONS[0].id);
    } catch {
      setError('This file is not a policy in JSON format.');
    }
  };
  return (
    <Load from={loaded}>{({ policy, versions }) => (
      <>
        <PageHead title={policy.name} note={policy.description}>
          <button type="button" className="secondary" onClick={onBack}>All policies</button>
          {writable && <button type="button" className="secondary" onClick={() => setDialog('details')}>Rename</button>}
          <button type="button" className="secondary" onClick={() => download(`${policy.name}.policy.json`, JSON.stringify({ name: policy.name, description: policy.description, document }, null, 2))}>Export</button>
          {writable && <label className="secondary ent-file">Import<input type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''; }} /></label>}
          {writable && <button type="button" className="primary" disabled={!draft || !review?.valid} onClick={() => setDialog('save')}>Save version</button>}
          {publishable && !draft && latest && latest.version !== policy.publishedVersion && <button type="button" className="primary" disabled={!review?.valid} onClick={() => setDialog('publish')}>Publish version {latest.version}</button>}
        </PageHead>
        {error && <Problem text={error} />}
        <Panel title="Where it applies" note="Every policy that applies is checked, and the strictest rule wins." action={publishable && <button type="button" className="secondary" onClick={() => setDialog('assign')}>Change</button>}>
          {policy.assignments.length === 0 ? <p className="ent-empty">Nowhere yet. The policy has no effect.</p>
            : <p>{policy.assignments.map(item => item.scope === 'organization' ? 'The whole organization' : `${item.scope} ${item.name ?? ''}`).join(', ')}</p>}
        </Panel>
        <Tabs label="Policy settings" value={tab} onChange={next => (next === 'json' ? openJson() : setTab(next))}
          tabs={[...SECTIONS.map(section => ({ id: section.id, label: section.title })), { id: 'json', label: 'JSON' }]} />
        {SECTIONS.filter(section => section.id === tab).map(section => (
          <Panel key={`${section.id}-${revision}`} title={section.title} note={section.note}>
            <fieldset className="ent-grid ent-bare" disabled={!writable} aria-label={section.title}>
              {section.settings.map(setting => <SettingInput key={setting.path} setting={setting} value={read(document, setting.path)} onChange={value => change(write(document, setting.path, value))} />)}
            </fieldset>
          </Panel>
        ))}
        {tab === 'json' && (
          <Panel title="JSON" note="The same document, for copying or for settings with many entries.">
            <textarea className="ent-json" aria-label="Policy document" spellCheck={false} readOnly={!writable} value={text} onChange={event => {
              setText(event.target.value);
              try { change(JSON.parse(event.target.value) as Json); setRevision(n => n + 1); setError(''); }
              catch { setReview(null); setError('The text is not valid JSON yet. The last valid text is kept.'); }
            }} />
          </Panel>
        )}
        <Panel title="Problems and conflicts">{review ? <Conflicts review={review} /> : <p className="ent-empty" role="status">Checking…</p>}</Panel>
        {review?.valid && <Panel title="Comparison with the published version"><Changes changes={review.changes ?? []} /></Panel>}
        <Panel title="Versions">
          <ul className="ent-list">
            {versions.map(version => (
              <li key={version.version}>
                <span>Version {version.version} {version.version === policy.publishedVersion && <Badge tone="good">Published</Badge>} {version.note}
                  <small>{version.authorEmail ?? 'System'}, {when(version.createdAt)}{version.publishedByEmail && `. Published by ${version.publishedByEmail}`}{version.restoredFrom && `. Restored from version ${version.restoredFrom}`}</small></span>
                {publishable && version.publishedAt && version.version !== policy.publishedVersion && <button type="button" className="secondary" onClick={() => setRollback(version)}>Roll back to this</button>}
              </li>
            ))}
            {versions.length === 0 && <li>No version yet</li>}
          </ul>
        </Panel>
        {writable && !policy.archivedAt && <button type="button" className="secondary" onClick={() => setDialog('archive')}>Archive policy</button>}

        {dialog === 'save' && <FormDialog title="Save version" fields={[{ name: 'note', label: 'What changed?', required: true }]} onClose={() => setDialog(null)}
          note="Devices keep using the published version until you publish this one."
          onSubmit={async values => {
            await request('POST', `/v1/policies/${id}/versions`, { document, note: values.note, basedOn: latest?.version ?? null });
            setDraft(null);
            loaded.reload();
          }} />}
        {dialog === 'publish' && latest && (
          <Modal title={`Publish version ${latest.version}?`} wide onClose={() => setDialog(null)}>
            <p className="ent-note">Devices receive it at their next contact, normally within a few minutes.</p>
            <Changes changes={review?.changes ?? []} />
            <PublishButtons onClose={() => setDialog(null)} onPublish={async () => { await request('POST', `/v1/policies/${id}/publish`, { version: latest.version }); loaded.reload(); }} />
          </Modal>
        )}
        {dialog === 'details' && <FormDialog title="Rename policy" initial={{ name: policy.name, description: policy.description }} onClose={() => setDialog(null)}
          fields={[{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'Description' }]}
          onSubmit={async values => { await request('PUT', `/v1/policies/${id}`, values); loaded.reload(); }} />}
        {dialog === 'archive' && <Confirm title={`Archive ${policy.name}?`} action="Archive" text="Its restrictions stop applying everywhere. Its versions stay available for audits."
          onConfirm={async () => { await request('DELETE', `/v1/policies/${id}`); onBack(); }} onClose={() => setDialog(null)} />}
        {rollback && <Confirm title={`Roll back to version ${rollback.version}?`} action="Roll back" text="The old settings become a new published version. The history stays complete."
          onConfirm={async () => { await request('POST', `/v1/policies/${id}/rollback`, { version: rollback.version }); setDraft(null); loaded.reload(); }} onClose={() => setRollback(null)} />}
        {dialog === 'assign' && <Assign policy={policy} onClose={() => setDialog(null)} onSaved={loaded.reload} />}
      </>
    )}</Load>
  );
}

function PublishButtons({ onPublish, onClose }: { onPublish: () => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      {error && <Problem text={error} />}
      <div className="ent-modal-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={busy} onClick={() => { setBusy(true); setError(''); onPublish().then(onClose, e => { setError(message(e)); setBusy(false); }); }}>{busy ? 'Publishing…' : 'Publish'}</button>
      </div>
    </>
  );
}

function Assign({ policy, onSaved, onClose }: { policy: Policy; onSaved: () => void; onClose: () => void }) {
  const can = useCan();
  const { request } = useSession();
  const [items, setItems] = useState(policy.assignments);
  const [scope, setScope] = useState('organization');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const teams = useLoad<Team[]>(can('teams.read') ? '/v1/teams' : null);
  const projects = useLoad<Project[]>(can('projects.read') ? '/v1/projects' : null);
  const members = useLoad<Page<Member>>(can('members.read') ? '/v1/members?limit=200' : null);
  const devices = useLoad<Page<Device>>(can('devices.read') ? '/v1/devices?limit=200&status=active' : null);
  const choices: Record<string, { id: string; name: string }[]> = {
    team: (teams.data ?? []).filter(team => team.kind === 'team'),
    department: (teams.data ?? []).filter(team => team.kind === 'department'),
    project: projects.data ?? [],
    user: (members.data?.items ?? []).map(member => ({ id: member.id, name: member.email })),
    device: (devices.data?.items ?? []).map(device => ({ id: device.id, name: `${device.name} (${device.userEmail})` })),
  };
  const add = () => {
    const found = choices[scope]?.find(choice => choice.id === target);
    if (scope !== 'organization' && !found) return;
    if (items.some(item => item.scope === scope && (item.scopeId ?? '') === (found?.id ?? ''))) return;
    setItems([...items, { scope, scopeId: found?.id ?? null, name: found?.name }]);
  };
  return (
    <Modal title="Where the policy applies" onClose={onClose}>
      <ul className="ent-list">
        {items.map((item, index) => (
          <li key={index}><span>{item.scope === 'organization' ? 'The whole organization' : `${item.scope}: ${item.name}`}</span>
            <button type="button" className="secondary" onClick={() => setItems(items.filter((_, at) => at !== index))}>Remove</button></li>
        ))}
        {items.length === 0 && <li>Nowhere</li>}
      </ul>
      <div className="ent-filters">
        <OptionSelect label="Scope" value={scope} onChange={next => { setScope(next); setTarget(''); }}>
          {['organization', 'department', 'team', 'project', 'user', 'device'].map(value => <option key={value} value={value}>{value === 'organization' ? 'Whole organization' : value}</option>)}
        </OptionSelect>
        {scope !== 'organization' && (
          <OptionSelect label="Name" value={target} onChange={next => setTarget(next)}>
            <option value="">Choose…</option>{choices[scope].map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
          </OptionSelect>
        )}
        <button type="button" className="secondary" onClick={add}>Add</button>
      </div>
      {error && <Problem text={error} />}
      <div className="ent-modal-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" onClick={() => {
          request('PUT', `/v1/policies/${policy.id}/assignments`, items.map(item => ({ scope: item.scope, scopeId: item.scopeId }))).then(() => { onSaved(); onClose(); }, e => setError(message(e)));
        }}>Save</button>
      </div>
    </Modal>
  );
}
