import { useState } from 'react';
import { Globe, Plus, SquareTerminal } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ConnectorView } from '../lib/types';
import { AddMcpServer } from './AddMcpServer';

const own = (item: ConnectorView) => item.authType === 'local' || item.id.startsWith('custom-');
export const connectorName = (item: ConnectorView) => item.name ?? item.id.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

/** The servers a person added, and every service that is connected. */
export function McpServers({ connectors, directory, selected, busy, onUse, onChange, onAll }: {
  connectors?: ConnectorView[]; directory?: string; selected: string[]; busy: boolean;
  onUse: (id: string, on: boolean) => void; onChange: (update: (current: ConnectorView[]) => ConnectorView[]) => void; onAll: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState('');
  const [removing, setRemoving] = useState('');
  const [error, setError] = useState('');
  const shown = connectors?.filter(item => own(item) || item.connected || item.connectionError) ?? [];
  const put = (next: ConnectorView) => onChange(current => current.some(item => item.id === next.id) ? current.map(item => item.id === next.id ? next : item) : [...current, next]);

  async function run(id: string, work: () => Promise<void>) {
    setPending(id); setError('');
    try { await work(); } catch (cause) { setError(errorMessage(cause)); } finally { setPending(''); }
  }
  const connect = (item: ConnectorView) => run(item.id, async () => put(await (item.authType === 'oauth' && !item.hasCredential ? api.signInConnector(item.id) : api.connectConnector(item.id))));
  const disconnect = (item: ConnectorView) => run(item.id, async () => {
    await api.disconnectConnector(item.id, false);
    onUse(item.id, false);
    put({ ...item, connected: false, connectionError: undefined, tools: [] });
  });
  const remove = (item: ConnectorView) => run(item.id, async () => {
    setRemoving('');
    if (item.connected || item.connectionError) await api.disconnectConnector(item.id, false);
    await (item.authType === 'local' ? api.removeLocalConnector(item.id) : api.removeRemoteConnector(item.id));
    onUse(item.id, false);
    onChange(current => current.filter(other => other.id !== item.id));
  });

  return <div className="mcp-servers">
    {adding ? <AddMcpServer directory={directory} onCancel={() => setAdding(false)} onAdded={item => { put(item); onUse(item.id, true); }} />
      : <button type="button" className="mcp-add-button" disabled={!nativeAvailable} onClick={() => setAdding(true)}><Plus size={17} aria-hidden="true" /><span><strong>Add a server</strong><small>Paste an address, a command, or a config from another app</small></span></button>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!connectors && nativeAvailable && <p className="panel-empty" role="status">Checking your servers…</p>}
    {shown.length > 0 && <ul className="mcp-list" aria-label="Your servers">{shown.map(item => {
      const name = connectorName(item);
      const Icon = item.authType === 'local' ? SquareTerminal : Globe;
      const locked = !nativeAvailable || !!pending;
      return <li key={item.id}>
        <Icon size={17} aria-hidden="true" />
        <div className="mcp-about"><strong>{name}</strong>
          <small data-state={item.connected ? 'on' : item.connectionError ? 'error' : 'off'}>{pending === item.id ? 'Working…' : item.connected ? `Connected · ${item.tools.length} ${item.tools.length === 1 ? 'tool' : 'tools'}` : item.connectionError ?? 'Not connected'}</small></div>
        {item.connected && <label className="mcp-use"><input type="checkbox" className="switch" checked={selected.includes(item.id)} disabled={locked || busy} onChange={event => onUse(item.id, event.target.checked)} />Use in threads</label>}
        <button type="button" className="secondary" disabled={locked} aria-label={`${item.connected ? 'Disconnect' : 'Connect'} ${name}`} onClick={() => void (item.connected ? disconnect(item) : connect(item))}>{item.connected ? 'Disconnect' : item.connectionError ? 'Try again' : 'Connect'}</button>
        {own(item) && (removing === item.id
          ? <span className="mcp-confirm"><button type="button" className="secondary danger" disabled={locked} onClick={() => void remove(item)}>Remove {name}</button><button type="button" className="secondary" onClick={() => setRemoving('')}>Keep</button></span>
          : <button type="button" className="secondary" disabled={locked} aria-label={`Remove ${name}`} onClick={() => setRemoving(item.id)}>Remove</button>)}
      </li>;
    })}</ul>}
    {connectors && !shown.length && !adding && <p className="mcp-none">No servers yet. Add your own here, or add a plugin from the marketplace.</p>}
    <p className="plugin-foot">Servers work in API threads. Connected agents use the servers from their own settings. <button type="button" onClick={onAll}>All services and advanced settings</button></p>
  </div>;
}
