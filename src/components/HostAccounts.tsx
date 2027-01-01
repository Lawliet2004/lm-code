import { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { api, errorMessage } from '../lib/api';
import { hostsChanged } from '../lib/repositoryHost';
import type { HostConnection, HostConnections, HostService } from '../lib/types';

const blank = { url: '', login: '', token: '' };

/** Repository hosts and issue trackers, with the accounts connected to each. */
export function HostAccounts({ onOpenIssues }: { onOpenIssues?: () => void }) {
  const [state, setState] = useState<HostConnections>();
  const [open, setOpen] = useState('');
  const [draft, setDraft] = useState(blank);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    api.sourceConnections({ action: 'list' }).then(value => { if (active) setState(value); }).catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, []);
  async function run(what: string, work: () => Promise<HostConnections | string>, done?: string) {
    setBusy(what);
    setError('');
    setNotice('');
    try {
      const result = await work();
      if (typeof result === 'string') setNotice(result);
      else { setState(result); setNotice(done ?? ''); hostsChanged(); }
      return true;
    } catch (e) { setError(errorMessage(e)); return false; }
    finally { setBusy(''); }
  }
  const show = (kind: string) => { setOpen(kind); setDraft(blank); setError(''); };
  async function disconnect(service: HostService, account: HostConnection) {
    if (!await confirm(`Remove the saved ${service.label} sign-in for ${account.name || account.login}? ${service.tracker ? 'Its issues disappear from every project.' : 'The token stays valid until you delete it on the server.'}`, { title: `Disconnect ${service.label}`, kind: 'warning' })) return;
    await run(account.id, () => api.sourceConnections({ action: 'disconnect', id: account.id }), `${service.label} is disconnected.`);
  }
  const section = (title: string, tracker: boolean) => <>
    <h3 className="host-group">{title}</h3>
    {state?.services.filter(service => service.tracker === tracker).map(service => {
      const accounts = state.connections.filter(c => c.kind === service.kind);
      return <div key={service.kind} className="preference-row preference-row-block host-service">
        <div className="host-head">
          <span className="preference-copy">
            <span className="preference-title">{service.label}</span>
            <span className="preference-desc">{describe(service, accounts.length)}</span>
          </span>
          {service.form && open !== service.kind && <button type="button" className="secondary" disabled={!!busy} onClick={() => show(service.kind)}
            aria-label={`Connect ${service.label}`}>{accounts.length ? 'Add another' : 'Connect'}</button>}
        </div>
        {accounts.map(account => <div key={account.id} className="host-account">
          <span><strong>{account.name || account.login}</strong> <small>{account.url.replace(/^https?:\/\//, '')}</small></span>
          <button type="button" disabled={!!busy} onClick={() => void run(account.id, async () => {
            const me = await api.sourceConnections<{ login: string; name: string }>({ action: 'check', id: account.id });
            return `${service.label} works. Signed in as ${me.name || me.login}.`;
          })}>{busy === account.id ? 'Checking…' : 'Check'}</button>
          <button type="button" disabled={!!busy} onClick={() => void disconnect(service, account)}>Disconnect</button>
        </div>)}
        {tracker && accounts.length > 0 && onOpenIssues && <button type="button" className="host-link" onClick={onOpenIssues}>Choose its projects on the Issues page</button>}
        {service.form && open === service.kind && <form className="host-form" aria-label={`Connect ${service.label}`} onSubmit={event => {
          event.preventDefault();
          void run(service.kind, () => api.sourceConnections({ action: 'connect', kind: service.kind, ...draft }), `${service.label} is connected.`)
            .then(worked => { if (worked) show(''); });
        }}>
          {service.form.address && <label>{service.kind === 'azure' ? 'Organization address' : 'Server address'}
            <input value={draft.url} placeholder={service.form.address} autoComplete="off" spellCheck={false} maxLength={2048} onChange={e => setDraft({ ...draft, url: e.target.value })} /></label>}
          {service.form.email && <label>Account email
            <input type="email" value={draft.login} autoComplete="off" maxLength={320} onChange={e => setDraft({ ...draft, login: e.target.value })} /></label>}
          <label>{service.kind === 'linear' ? 'Personal API key' : 'Access token'}
            <input type={draft.token.trimStart().startsWith('op://') ? 'text' : 'password'} value={draft.token} autoComplete="off" spellCheck={false} maxLength={4096} autoFocus onChange={e => setDraft({ ...draft, token: e.target.value })} /></label>
          <p className="preference-desc">
            {service.form.permissions && <>Permissions: {service.form.permissions}. </>}The token is kept in this computer's secure storage. A 1Password reference (op://…) works too.
            {service.form.tokenPage && <> <a href={service.form.tokenPage} target="_blank" rel="noreferrer">{service.kind === 'azure' ? 'How to create one' : 'Create one'} <ExternalLink size={12} aria-hidden="true" /></a></>}
          </p>
          <div className="host-actions">
            <button type="button" className="secondary" disabled={!!busy} onClick={() => show('')}><X size={13} aria-hidden="true" /> Cancel</button>
            <button className="primary" disabled={!!busy || !draft.token.trim() || service.form.email && !draft.login.trim()}>{busy === service.kind ? 'Checking the token…' : 'Connect'}</button>
          </div>
        </form>}
      </div>;
    })}
  </>;
  return <section className="preference-section" aria-labelledby="git-accounts-heading">
    <div className="preference-section-heading">
      <h2 id="git-accounts-heading">Connected accounts</h2>
      <p>Where your repositories and issues live. Git itself keeps using its own sign-in to push and pull.</p>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p role="status" className="catalog-notice">{notice}</p>}
    <div className="preference-group">
      {!state ? !error && <p role="status" className="preference-row preference-desc">Reading accounts…</p> : <>
        {section('Repository hosts', false)}
        {section('Issue trackers', true)}
      </>}
    </div>
  </section>;
}

function describe(service: HostService, accounts: number) {
  if (accounts) return accounts === 1 ? 'Connected' : `${accounts} accounts connected`;
  if (service.environment) return 'Uses the token from your environment';
  if (service.tool?.installed) return service.form
    ? `Uses ${service.tool.name} when it is signed in, or connect a token here`
    : `Uses ${service.tool.name}. Sign in with ${service.tool.login}`;
  if (service.tool && !service.form) return `Install ${service.tool.name}, then sign in with ${service.tool.login}`;
  return service.tracker ? 'Shows its issues next to your code' : 'Public repositories can be read without an account';
}
