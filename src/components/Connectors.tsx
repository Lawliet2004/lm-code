import { ChevronDown, LogIn, Pencil, Plus, Search, Trash2, Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable, type LocalServerConfig } from '../lib/api';
import catalog from '../lib/catalog.json';
import type { ConnectorView } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsSection } from '../settings/ui';
import { LocalConnectorForm } from './LocalConnectorForm';
import { ServiceIcon, serviceName } from './ServiceIcon';
import { ConfirmButton } from './ui/ConfirmButton';
import { MoreMenu } from './ui/Menu';
import './Catalog.css';

const presets: ConnectorView[] = catalog.connectors.map(item => ({
  id: item.name, description: item.description, url: item.url,
  authType: item.auth?.type === 'dcr' ? 'oauth' : item.auth?.type === 'header' ? 'apiKey' : 'none',
  connected: false, hasCredential: false, tools: [],
}));
const nameOf = (item: ConnectorView) => item.name ?? (item.authType === 'local' ? item.description : serviceName(item.id));
const isMine = (item: ConnectorView) => item.connected || item.hasCredential || item.authType === 'local' || item.id.startsWith('custom-') || !!item.connectionError;
interface Task { server: string; id: string; tool: string }

export function Connectors() {
  const [items, setItems] = useState(presets);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [outcome, setOutcome] = useState('');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string>();
  const [form, setForm] = useState<LocalServerConfig | 'new'>();
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    if (api.connectorTask) void api.connectorTask('list').then(rows => { if (current) setTasks(rows as Task[]); }, e => { if (current) setError(errorMessage(e)); });
    api.listConnectors().then(value => { if (current) setItems(value); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, []);
  async function run(id: string, work: () => Promise<unknown>) {
    setPending(id); setError('');
    try { await work(); } catch (e) { setError(errorMessage(e)); } finally { setPending(''); setSigningIn(false); }
  }
  const refresh = async () => setItems(await api.listConnectors());
  const connect = (item: ConnectorView, signIn: boolean, token?: string) => {
    setSigningIn(signIn);
    return run(item.id, async () => {
      const connected = await (signIn ? api.signInConnector(item.id) : api.connectConnector(item.id, token || undefined));
      setItems(current => current.map(value => (value.id === item.id ? connected : value)));
    });
  };
  const disconnect = (item: ConnectorView, forget: boolean) => run(item.id, async () => { await api.disconnectConnector(item.id, forget); await refresh(); });
  async function checkTask(action: 'check' | 'cancel', { server, id }: Task) {
    setPending(id); setError(''); setOutcome('');
    try {
      const reply = await api.connectorTask(action, server, id);
      setOutcome(JSON.stringify(reply, null, 2));
      // Cancellation is only an acknowledgement. Verify by ID without replaying the tool.
      if (action === 'cancel') {
        const status = await api.connectorTask('check', server, id) as { status: string };
        if (status.status !== 'Working') setOutcome(JSON.stringify(status, null, 2));
      }
    } catch (e) { setError(errorMessage(e)); }
    finally {
      // A live call can finish while this page is open, including during cancellation.
      try { setTasks(await api.connectorTask('list') as Task[]); } catch (e) { setError(errorMessage(e)); }
      setPending('');
    }
  }

  const words = query.trim().toLowerCase();
  const found = items.filter(item => `${nameOf(item)} ${item.id} ${item.description}`.toLowerCase().includes(words));
  const list = (title: string, description: string, part: ConnectorView[]) => part.length > 0 && <SettingsSection title={title} description={description}><ul className="catalog">{part.map(item =>
    <ConnectorRow key={item.id} item={item} open={open === item.id} onToggle={() => setOpen(open === item.id ? undefined : item.id)} busy={!!pending} working={pending === item.id ? (signingIn ? 'Waiting for the browser…' : 'Connecting…') : ''}
      onConnect={(signIn, token) => { if (item.authType === 'apiKey' && !item.hasCredential && !token) setOpen(item.id); else void connect(item, signIn, token); }}
      onCancel={signingIn && pending === item.id ? () => void api.cancelConnectorSignIn().catch(e => setError(errorMessage(e))) : undefined}
      onDisconnect={forget => void disconnect(item, forget)}
      onEdit={() => void run(item.id, async () => { setForm(await api.readLocalConnector(item.id)); })}
      onRemove={() => void run(item.id, async () => { await api.disconnectConnector(item.id, false); await api.removeLocalConnector(item.id); await refresh(); })} />)}</ul></SettingsSection>;

  return <SettingsPage title="Connectors" description="Services and MCP servers for API models. A thread uses only what you turn on for it. Connected agents manage their own."
    actions={<button type="button" className="secondary" disabled={!nativeAvailable || !!form} onClick={() => setForm('new')}><Plus size={14} aria-hidden="true" /> Add local server</button>}>
    <label className="catalog-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="Search connectors" placeholder="Search connectors" value={query} onChange={event => setQuery(event.target.value)} /></label>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {form && <LocalConnectorForm key={form === 'new' ? 'new' : form.id} open initial={form === 'new' ? undefined : form} onCancel={() => setForm(undefined)} onSaved={async () => { setForm(undefined); await refresh(); }} />}
    {tasks.length > 0 && <SettingsSection title="Delegated tasks" description="Work a server does on its own after it was asked."><ul className="catalog">{tasks.map(task => <li key={JSON.stringify([task.server, task.id])}><div className="catalog-head">
      <span className="catalog-copy"><strong>{task.tool}</strong><small>{nameOf(items.find(item => item.id === task.server) ?? { ...presets[0], id: task.server, name: task.server })} · {task.id}</small></span>
      <span className="catalog-tools"><button type="button" className="secondary" disabled={!!pending} onClick={() => void checkTask('check', task)}>Check result</button><button type="button" className="secondary" disabled={!!pending} onClick={() => void checkTask('cancel', task)}>Cancel task</button></span></div></li>)}</ul></SettingsSection>}
    {outcome && <pre className="catalog-outcome" role="status">{outcome}</pre>}
    {list('Yours', 'Keys and sign-ins are encrypted on this computer.', found.filter(isMine))}
    {list('Available', 'What you approve is sent to the service.', found.filter(item => !isMine(item)))}
    {words && !found.length && <SettingsEmpty icon={<Search size={20} />} title={`Nothing matches “${query}”`} />}
  </SettingsPage>;
}

function ConnectorRow({ item, open, onToggle, busy, working, onConnect, onCancel, onDisconnect, onEdit, onRemove }: {
  item: ConnectorView; open: boolean; onToggle: () => void; busy: boolean; working: string; onConnect: (signIn: boolean, token?: string) => void; onCancel?: () => void;
  onDisconnect: (forget: boolean) => void; onEdit: () => void; onRemove: () => void;
}) {
  const [token, setToken] = useState('');
  const local = item.authType === 'local', name = nameOf(item);
  const signIn = item.authType === 'oauth' && !item.hasCredential;
  const locked = !nativeAvailable || busy;
  return <li data-on={item.connected || undefined}>
    <div className="catalog-head">
      <ServiceIcon id={item.id} />
      <button type="button" className="catalog-copy" aria-expanded={open} onClick={onToggle}><strong>{name}<ChevronDown size={13} aria-hidden="true" /></strong><small>{local ? 'Runs on this computer' : item.id.startsWith('custom-') ? 'Added by you' : item.description}</small></button>
      <span className="catalog-tools">
        {item.connected ? <span className="catalog-state"><i aria-hidden="true" />{item.tools.length} {item.tools.length === 1 ? 'tool' : 'tools'}</span>
          : onCancel ? <button type="button" className="secondary" onClick={onCancel}>Cancel sign-in</button>
          : <button type="button" className="secondary" disabled={locked} aria-label={`${signIn ? 'Sign in to' : 'Connect'} ${name}`} onClick={() => onConnect(signIn)}>{working || (signIn ? 'Sign in' : 'Connect')}</button>}
        {(item.connected || item.hasCredential || local || item.connectionError) && <MoreMenu label={`Actions for ${name}`} disabled={locked} items={[
          (item.connected || !!item.connectionError) && { label: 'Disconnect', icon: <Unplug size={14} />, onPick: () => onDisconnect(false) },
          local && !item.connected && { label: 'Edit', icon: <Pencil size={14} />, onPick: onEdit },
          item.authType === 'oauth' && item.hasCredential && { label: 'Sign in again', icon: <LogIn size={14} />, onPick: () => onConnect(true) },
          item.hasCredential && { label: 'Forget the sign-in', icon: <Trash2 size={14} />, danger: true, onPick: () => onDisconnect(true) },
          local && !item.connected && { label: 'Remove', icon: <Trash2 size={14} />, danger: true, onPick: onToggle, title: 'Asks once more below' },
        ]} />}
      </span>
    </div>
    {item.connectionError && <p className="catalog-problem" role="alert">Could not connect: {item.connectionError}</p>}
    {open && <div className="catalog-more">
      <p>{local ? 'Connecting starts this program with your files and your network. Disconnecting stops it.' : <>Address <code>{item.url}</code>. {item.authType === 'oauth' ? 'You sign in with your browser.' : item.authType === 'apiKey' ? 'Your key is sent only to this address.' : 'No account is needed.'}</>}</p>
      {item.authType === 'apiKey' && !item.connected && <form onSubmit={event => { event.preventDefault(); if (token || item.hasCredential) { onConnect(false, token); setToken(''); } }}>
        <span className="ui-text" data-wide><span className="ui-text-box"><input type="password" aria-label={`API key for ${name}`} autoComplete="off" autoFocus={!item.hasCredential} value={token} placeholder={item.hasCredential ? 'Saved. Write a new one to replace it' : 'API key'} onChange={event => setToken(event.target.value)} /></span></span>
        <button className="primary" disabled={locked || (!token && !item.hasCredential)}>{working || 'Connect'}</button></form>}
      {local && !item.connected && <span><ConfirmButton label="Remove server" confirm="Confirm remove" className="secondary" disabled={locked} onConfirm={onRemove} /></span>}
      {item.connected && item.tools.length > 0 && <ul className="catalog-parts">{item.tools.map(tool => <li key={tool.name}><details><summary><code>{tool.name}</code><span>{tool.description}</span></summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details></li>)}</ul>}
    </div>}
  </li>;
}
