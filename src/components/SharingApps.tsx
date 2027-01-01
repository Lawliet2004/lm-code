import { useState } from 'react';
import { Plug } from 'lucide-react';
import { api, errorMessage, type SharingState } from '../lib/api';
import { when } from '../lib/scheduledTasks';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { CopyButton } from './SharingLink';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice } from './ui/Fields';

const MAY = [{ value: 'read', label: 'Read' }, { value: 'write', label: 'Read and write' }] as const;
type May = (typeof MAY)[number]['value'];

/** What somebody pastes to connect a program. Each one writes its settings in its own way. */
export const connections = (address: string, key: string) => [
  { name: 'Claude Code', text: `claude mcp add --transport http lm-code ${address}/mcp --header "Authorization: Bearer ${key}"` },
  { name: 'Other apps', text: JSON.stringify({ mcpServers: { 'lm-code': { type: 'http', url: `${address}/mcp`, headers: { Authorization: `Bearer ${key}` } } } }, null, 2) },
];

/** Programs that use the threads here through MCP. */
export function SharingApps({ state, run }: { state: SharingState; run: (action: string, input?: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = useState('');
  const [may, setMay] = useState<May>('write');
  const [made, setMade] = useState<{ name: string; key: string }>();
  const [error, setError] = useState('');
  const apps = state.sessions.filter(session => session.app);
  const here = state.addresses.find(address => address.kind === 'here')?.url ?? `http://localhost:${state.port}`;
  async function make() {
    setError('');
    try {
      const { key } = await api.sharing('connectApp', { name: name.trim(), scope: may }) as unknown as { key: string };
      setMade({ name: name.trim(), key }); setName('');
      await run('status');
    } catch (e) { setError(errorMessage(e)); }
  }
  return <SettingsSection title="Other agents and apps" description="Claude Code, Codex and other programs with MCP can use your threads: start them, read them and wait for the answer. They can never allow what an agent asks for.">
    {error && <p className="settings-foot" role="alert" data-bad>{error}</p>}
    {apps.map(app => <SettingsRow key={app.id} title={app.name} description={`Used ${when(app.lastSeen)}, added ${when(app.createdAt)}.`}
      control={<span className="settings-pair"><Choice label={`What ${app.name} may do`} value={app.scope as May} options={MAY} onChange={scope => void run('scope', { id: app.id, scope })} />
        <ConfirmButton label="Remove" confirm="Remove it?" onConfirm={() => { setMade(undefined); void run('revoke', { id: app.id }); }} /></span>} />)}
    {made ? <div className="sharing-app"><strong>Connect {made.name}</strong><p>The key is shown only now. Whoever has it can use your threads.</p>
      {connections(here, made.key).map(way => <div key={way.name}><span>{way.name}</span><pre tabIndex={0} aria-label={`Settings for ${way.name}`}>{way.text}</pre><CopyButton text={way.text} label={`Copy for ${way.name}`} /></div>)}
      <button type="button" className="secondary" onClick={() => setMade(undefined)}>Done</button></div>
      : <form className="preference-row sharing-app-new" onSubmit={event => { event.preventDefault(); if (name.trim()) void make(); }}>
        <input type="text" aria-label="Name of the app" placeholder="Name, such as Codex" maxLength={60} value={name} onChange={event => setName(event.target.value)} />
        <Choice label="The app may" value={may} options={MAY} onChange={setMay} />
        <button className="secondary" disabled={!name.trim()}><Plug size={14} aria-hidden="true" /> Connect</button></form>}
    {may === 'write' && !made && <p className="settings-foot">Threads it starts work with the permissions your new threads have.</p>}
  </SettingsSection>;
}
