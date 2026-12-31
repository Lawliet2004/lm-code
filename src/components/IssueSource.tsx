import { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { hostsChanged } from '../lib/repositoryHost';
import type { HostConnections, HostInfo } from '../lib/types';

const STORED = 'lmcode.issueSource.v1';
function stored(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(STORED) ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
/** The tracker last chosen for a project. Without one, the repository's own issues are shown. */
export function readIssueSource(root?: string) {
  const id = root ? stored()[root] : undefined;
  return typeof id === 'string' && id ? id : undefined;
}
export function saveIssueSource(root: string, id?: string) {
  const all = stored();
  if (id) all[root] = id;
  else delete all[root];
  try { localStorage.setItem(STORED, JSON.stringify(all)); } catch { /* This view keeps it. */ }
}

type Scope = { id: string; key: string; name: string; url: string };

/** Choose where a project's issues come from, and connect Linear teams or Jira projects to it. */
export function IssueSource({ root, info, value, onChange, onOpenAccounts }: {
  root: string; info?: HostInfo; value?: string; onChange: (id?: string) => void; onOpenAccounts?: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const own = info?.host?.can.issues;
  if (!info) return null;
  return <>
    <select aria-label="Source of issues" value={value ?? ''} onChange={event => {
      if (event.target.value === '+') setAdding(true);
      else onChange(event.target.value || undefined);
    }}>
      {(own || !value) && <option value="">{own ? `${info.host!.label} issues` : 'No source'}</option>}
      {info.trackers.map(t => <option key={t.id} value={t.id}>{t.label}: {t.name}</option>)}
      <option value="+">Linear and Jira…</option>
    </select>
    {adding && <TrackerPicker root={root} info={info} onOpenAccounts={onOpenAccounts} onClose={() => setAdding(false)}
      onAdded={id => { setAdding(false); onChange(id); }} onRemoved={id => { if (id === value) onChange(undefined); }} />}
  </>;
}

function TrackerPicker({ root, info, onClose, onAdded, onRemoved, onOpenAccounts }: {
  root: string; info: HostInfo; onClose: () => void; onAdded: (id: string) => void; onRemoved: (id: string) => void; onOpenAccounts?: () => void;
}) {
  const [accounts, setAccounts] = useState<HostConnections>();
  const [account, setAccount] = useState('');
  const [scopes, setScopes] = useState<Scope[]>();
  const [scope, setScope] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.sourceConnections({ action: 'list' }).then(found => {
      if (!active) return;
      setAccounts(found);
      const trackers = found.services.filter(s => s.tracker).map(s => s.kind);
      setAccount(found.connections.find(c => trackers.includes(c.kind))?.id ?? '');
    }).catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!account) return;
    let active = true;
    setScopes(undefined);
    setScope('');
    setError('');
    api.sourceConnections<{ scopes: Scope[] }>({ action: 'scopes', id: account })
      .then(found => { if (active) setScopes(found.scopes); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [account]);
  const trackers = accounts?.services.filter(s => s.tracker) ?? [];
  const usable = accounts?.connections.filter(c => trackers.some(s => s.kind === c.kind)) ?? [];
  const label = (kind: string) => trackers.find(s => s.kind === kind)?.label ?? kind;
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); hostsChanged(); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <section className="gh-create gh-trackers" aria-label="Linear and Jira">
    <header><strong>Linear and Jira</strong>
      <button type="button" className="gh-ghost" aria-label="Close" onClick={onClose}><X size={14} /></button></header>
    <p className="gh-muted">Connected teams and projects are shown for this repository and all of its worktrees.</p>
    {info.trackers.length > 0 && <ul className="gh-people">{info.trackers.map(t => <li key={t.id}>
      <span>{t.label}: {t.name} <small>{t.key}</small></span>
      <button type="button" className="gh-ghost" aria-label={`Remove ${t.name}`} title="Remove" disabled={busy}
        onClick={() => void run(async () => { await api.sourceConnections({ action: 'unbind', root, id: t.id }); onRemoved(t.id); })}><Trash2 size={14} /></button>
    </li>)}</ul>}
    {accounts && !usable.length ? <p className="gh-muted">Connect a Linear or Jira account first.{' '}
      {onOpenAccounts && <button type="button" className="secondary" onClick={onOpenAccounts}>Open accounts</button>}</p>
      : <form className="gh-fields" onSubmit={event => {
        event.preventDefault();
        void run(async () => { onAdded((await api.sourceConnections<{ id: string }>({ action: 'bind', root, id: account, scope })).id); });
      }}>
        <label>Account
          <select value={account} disabled={!accounts || busy} onChange={event => setAccount(event.target.value)}>
            {!accounts && <option value="">Loading…</option>}
            {usable.map(c => <option key={c.id} value={c.id}>{label(c.kind)}: {c.name || c.login}</option>)}
          </select></label>
        <label>Team or project
          <select value={scope} disabled={!scopes || busy} onChange={event => setScope(event.target.value)}>
            <option value="">{scopes ? scopes.length ? 'Choose one' : 'Nothing to choose' : error ? 'Unavailable' : 'Loading…'}</option>
            {scopes?.map(s => <option key={s.id} value={s.id}>{s.name} ({s.key})</option>)}
          </select></label>
        <div className="gh-create-actions"><button className="primary" disabled={!scope || busy}><Plus size={14} aria-hidden="true" /> {busy ? 'Connecting…' : 'Show its issues'}</button></div>
      </form>}
    {error && <p className="error-banner" role="alert">{error}</p>}
  </section>;
}
