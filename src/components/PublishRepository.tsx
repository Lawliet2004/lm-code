import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { hostsChanged } from '../lib/repositoryHost';
import type { HostConnections } from '../lib/types';
import { OptionSelect } from './ui/OptionSelect';

const plainName = (root: string) => (root.split(/[\\/]/).filter(Boolean).pop() ?? '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '');

/** Create a repository on a host for a project that has none, and push to it. */
export function PublishRepository({ root, ghAvailable, onPublished }: { root: string; ghAvailable?: boolean; onPublished: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<HostConnections>();
  const [target, setTarget] = useState('');
  const [owners, setOwners] = useState<string[]>();
  const [owner, setOwner] = useState('');
  const [name, setName] = useState(() => plainName(root));
  const [priv, setPriv] = useState(true);
  const [ssh, setSsh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const targets = [
    ...(ghAvailable ? [{ id: 'github', kind: 'github', connection: undefined as string | undefined, label: 'GitHub' }] : []),
    ...(state?.connections ?? []).flatMap(c => {
      const service = state!.services.find(s => s.kind === c.kind);
      return service?.can.publish ? [{ id: c.id, kind: c.kind as string, connection: c.id as string | undefined, label: `${service.label} (${c.name || c.login})` }] : [];
    }),
  ];
  const picked = targets.find(t => t.id === target) ?? targets[0];
  useEffect(() => {
    if (!open) return;
    let active = true;
    api.sourceConnections({ action: 'list' }).then(value => { if (active) setState(value); }).catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [open]);
  const { kind, connection } = picked ?? {};
  useEffect(() => {
    if (!open || !kind) return;
    let active = true;
    setOwners(undefined);
    setOwner('');
    setError('');
    api.sourceConnections<{ owners: string[] }>({ action: 'owners', kind, ...(connection && { id: connection }) }).then(value => {
      if (!active) return;
      setOwners(value.owners);
      setOwner(value.owners[0] ?? '');
    }).catch(e => { if (active) { setOwners([]); setError(errorMessage(e)); } });
    return () => { active = false; };
  }, [open, kind, connection]);
  async function publish() {
    if (!picked) return;
    setBusy(true);
    setError('');
    try {
      const { url } = await api.repositoryPublish(root, { kind: picked.kind, connection: picked.connection, owner, name: name.trim(), private: priv, ssh });
      setOpen(false);
      onPublished(url);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); hostsChanged(); }
  }
  if (!open) return <button type="button" className="preference-row preference-nav" onClick={() => setOpen(true)}>
    <span className="preference-copy">
      <span className="preference-title">Publish repository</span>
      <span className="preference-desc">Create a repository on GitHub, GitLab or another host, and push this project to it.</span>
    </span>
  </button>;
  return <form className="preference-row preference-row-block host-form" aria-label="Publish repository" onSubmit={event => { event.preventDefault(); void publish(); }}>
    <span className="preference-title">Publish repository</span>
    {state && !targets.length ? <p className="preference-desc">Sign in to GitHub CLI, or connect an account below, then publish.</p> : <>
      <div className="field-pair">
        <div className="gh-field">Host
          <OptionSelect label="Host" align="start" value={picked?.id ?? ''} disabled={busy} onChange={setTarget}>
            {targets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </OptionSelect></div>
        <div className="gh-field">Owner
          <OptionSelect label="Owner" align="start" value={owner} disabled={busy || !owners?.length} onChange={setOwner}>
            {!owners?.length && <option value="">{owners ? 'None found' : 'Loading…'}</option>}
            {owners?.map(o => <option key={o}>{o}</option>)}
          </OptionSelect></div>
      </div>
      <label>Name
        <input value={name} disabled={busy} maxLength={100} autoComplete="off" spellCheck={false} onChange={e => setName(e.target.value)} /></label>
      <label className="clone-check"><input type="checkbox" checked={priv} disabled={busy} onChange={e => setPriv(e.target.checked)} /> Private</label>
      {picked?.kind !== 'github' && <label className="clone-check"><input type="checkbox" checked={ssh} disabled={busy} onChange={e => setSsh(e.target.checked)} /> Push over SSH</label>}
    </>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="host-actions">
      <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      <button className="primary" disabled={busy || !owner || !name.trim()}>{busy ? 'Publishing…' : priv ? 'Publish privately' : 'Publish for everyone'}</button>
    </div>
  </form>;
}
