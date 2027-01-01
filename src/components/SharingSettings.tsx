import { Pencil, QrCode, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable, type SharingScope, type SharingState, type TailscaleState } from '../lib/api';
import { formatSoon } from '../lib/clock';
import { when } from '../lib/scheduledTasks';
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { SharingApps } from './SharingApps';
import { Code, CopyButton, KINDS, SharingLink } from './SharingLink';
import type { Page } from './Sidebar';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice, NumberField, Switch, TextField } from './ui/Fields';
import { Select } from './ui/Select';
import './SharingSettings.css';

const SCOPES = [
  { value: 'read', label: 'Read', hint: 'See the threads and what agents say' },
  { value: 'write', label: 'Read and write', hint: 'Also send messages, start threads and stop them' },
  { value: 'approve', label: 'Read, write and approve', hint: 'Also allow what an agent asks for' },
] as const satisfies readonly { value: SharingScope; label: string; hint: string }[];
export const GUEST_SCOPES = [{ value: 'read', label: 'Read' }, { value: 'suggest', label: 'Read and suggest' }] as const;
interface Invite { code: string; until: number; known: string[] }

export function SharingSettings({ onNavigate }: { onNavigate?: (page: Page) => void }) {
  const [state, setState] = useState<SharingState>();
  const [error, setError] = useState('');
  const [scope, setScope] = useState<SharingScope>('approve');
  const [invite, setInvite] = useState<Invite>();
  const [paired, setPaired] = useState('');
  const [renaming, setRenaming] = useState<string>();
  const waiting = useRef<Invite>(undefined);
  waiting.current = invite;
  const show = useCallback((next: SharingState) => {
    setState(next);
    // The link is used up as soon as somebody new is there.
    const added = waiting.current && next.sessions.find(session => !session.app && !waiting.current!.known.includes(session.id));
    if (added) { setInvite(undefined); setPaired(added.name); }
  }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    const read = () => api.sharing('status').then(next => { if (current) show(next); }, e => { if (current) setError(errorMessage(e)); });
    void read();
    const stop = api.onSharingChanged(() => void read());
    // A link that nobody used must not stay valid behind a closed page.
    return () => { current = false; void stop.then(off => off(), () => {}); if (waiting.current) void api.sharing('withdraw').catch(() => {}); };
  }, [show]);
  async function run(action: string, input?: Record<string, unknown>) {
    setError('');
    try { show(await api.sharing(action, input)); } catch (e) { setError(errorMessage(e)); }
  }
  async function make() {
    setError(''); setPaired('');
    try { const { code, until } = await api.sharingInvite(scope); setInvite({ code, until, known: state!.sessions.map(session => session.id) }); } catch (e) { setError(errorMessage(e)); }
  }
  const listening = state?.listening;
  const [outside, setOutside] = useState<TailscaleState>();
  const [working, setWorking] = useState('');
  const on = !!state?.on, port = state?.port;
  // Asking Tailscale takes a moment, so the page does not wait for it.
  useEffect(() => { if (nativeAvailable && on && port) void api.tailscale?.('tailscale').then(setOutside, () => {}); }, [on, port]);
  async function secure(want: boolean) {
    setWorking('tailscale'); setError('');
    try { setOutside(await api.tailscale(want ? 'tailscaleOn' : 'tailscaleOff')); show(await api.sharing('status')); } catch (e) { setError(errorMessage(e)); } finally { setWorking(''); }
  }
  const asking = state?.sessions.filter(session => session.waiting) ?? [], inside = state?.sessions.filter(session => !session.waiting && !session.app) ?? [];
  const devices = inside.filter(session => !session.only), guests = inside.filter(session => session.only);

  return <SettingsPage title="Sharing & access" description="Follow and steer your threads from a phone or another computer. Files, settings and terminals stay here.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!nativeAvailable ? <SettingsEmpty icon={<Smartphone size={20} />} title="Sharing needs the desktop app" /> : <>
      <SettingsSection title="Access">
        <SettingsRow title="Let other devices in" description={state?.on ? 'Only devices you paired. LM Code has to stay open.' : 'Opens a page with your threads. Nobody gets in without a link you make.'}
          control={id => <Switch id={id} label="Let other devices in" checked={state?.on ?? false} disabled={!state} onChange={on => { setInvite(undefined); void run('set', { on }); }} />} />
        {state?.on && <>
          {state.error && <p className="settings-foot" role="alert" data-bad>{state.error}</p>}
          <SettingsRow title="Reachable from" description={state.network ? 'Only from private networks, never from the internet.' : 'Use this with a tunnel of your own.'}
            control={<Choice label="Reachable from" value={state.network ? 'network' : 'here'} options={[{ value: 'network', label: 'Devices nearby' }, { value: 'here', label: 'This computer only' }]} onChange={value => { setInvite(undefined); void run('set', { network: value === 'network' }); }} />} />
          <SettingsRow title="Ask before a new device gets in" description="A link alone is then not enough. You allow each device here."
            control={id => <Switch id={id} label="Ask before a new device gets in" checked={state.confirm ?? false} onChange={on => void run('confirm', { on })} />} />
          <SettingsRow title="Port" control={<NumberField label="Port" value={state.port} min={1024} max={65535} onCommit={port => { setInvite(undefined); void run('set', { port }); }} />} />
          {outside?.installed && <SettingsRow title="HTTPS through Tailscale" description={!outside.running ? 'Tailscale is not connected right now.' : outside.address ? 'Encrypted, with a certificate. Phones need it for messages from this page.' : 'Gives this page an encrypted address inside your tailnet. Phones need it for messages from this page.'}
            control={id => <Switch id={id} label="HTTPS through Tailscale" checked={!!outside.address} disabled={!outside.running || working === 'tailscale'} onChange={next => void secure(next)} />} />}
          {listening && <ul className="sharing-addresses" aria-label="Addresses">{state.addresses.map(address => <li key={address.url}><code>{address.url}</code><span data-kind={address.kind}>{KINDS[address.kind]}</span><CopyButton text={address.url} label={`Copy ${address.url}`} /></li>)}</ul>}
          {listening && state.network && !state.addresses.some(address => address.kind !== 'here') && <p className="settings-foot">This computer is in no network right now.</p>}
        </>}
      </SettingsSection>

      {state?.on && <SettingsSection title="Add a device" description="Open the link on the other device, or scan its code with the camera.">
        {invite && listening ? <SharingLink invite={invite} state={state} onOver={() => setInvite(undefined)} onCancel={() => { setInvite(undefined); void api.sharing('withdraw').catch(() => {}); }} />
          : <>
            <SettingsRow title="It may" control={id => <Select id={id} label="It may" value={scope} options={SCOPES} onChange={setScope} />} />
            <div className="preference-row sharing-make"><span role="status">{paired && `${paired} is paired.`}</span><button type="button" className="primary" disabled={!listening} onClick={() => void make()}><QrCode size={14} aria-hidden="true" /> Make a link</button></div></>}
      </SettingsSection>}

      {!!asking.length && <SettingsSection title="Waiting for you" description="They used a link of yours. Refuse what you do not know.">
        {asking.map(session => <SettingsRow key={session.id} title={session.name} description={session.only ? `A guest of “${session.title ?? 'a thread'}”.` : `Came ${when(session.createdAt)}.`}
          control={<span className="settings-pair"><button type="button" className="secondary" onClick={() => void run('revoke', { id: session.id })}>Refuse</button><button type="button" className="primary" onClick={() => void run('allow', { id: session.id })}>Allow</button></span>} />)}
      </SettingsSection>}

      {!!devices.length && <SettingsSection title="Devices" description="A device that stays away for 30 days is signed out."
        action={<ConfirmButton label="Sign all out" confirm="Sign them all out?" onConfirm={() => void run('revokeAll')} />}>
        {devices.map(session => <SettingsRow key={session.id} title={session.name} description={`Seen ${when(session.lastSeen)}, paired ${when(session.createdAt)}.${state!.push?.devices.includes(session.id) ? ' Gets messages.' : ''}`}
          control={<span className="settings-pair">
            {renaming === session.id ? <TextField label={`Name of ${session.name}`} value={session.name} maxLength={60} autoFocus onCommit={name => { if (name) void run('rename', { id: session.id, name }); }} onDone={() => setRenaming(undefined)} />
              : <button type="button" className="icon-button" aria-label={`Rename ${session.name}`} title="Rename" onClick={() => setRenaming(session.id)}><Pencil size={14} /></button>}
            <Select label={`What ${session.name} may do`} value={session.scope} options={SCOPES} onChange={next => void run('scope', { id: session.id, scope: next })} />
            <ConfirmButton label="Sign out" confirm="Sign it out?" onConfirm={() => void run('revoke', { id: session.id })} /></span>} />)}
      </SettingsSection>}

      {!!guests.length && <SettingsSection title="Guests" description="They see one thread, until their time is over. Give out a link from the menu of a thread.">
        {guests.map(session => <SettingsRow key={session.id} title={session.name} description={`“${session.title ?? 'A thread that is gone'}”${session.until ? `, until ${formatSoon(session.until)}` : ''}.`}
          control={<span className="settings-pair"><Choice label={`What ${session.name} may do`} value={session.scope as 'read' | 'suggest'} options={GUEST_SCOPES} onChange={next => void run('scope', { id: session.id, scope: next })} />
            <ConfirmButton label="End" confirm="End the visit?" onConfirm={() => void run('revoke', { id: session.id })} /></span>} />)}
      </SettingsSection>}

      {state?.on && <SharingApps state={state} run={run} />}

      {state?.push && <Messages push={state.push} run={run} />}

      {state?.on && <SettingsSection title="Good to know" plain><ul className="sharing-notes">
        <li>What your network carries is not encrypted. In a café or an office, use <button type="button" className="text-button" onClick={() => void api.openExternal('https://tailscale.com/download')}>Tailscale</button> on both devices. Its address appears above.</li>
        <li>A sleeping computer cannot be reached. {onNavigate && <button type="button" className="text-button" onClick={() => onNavigate('maintenance')}>Choose when it stays awake</button>}</li>
        <li>The page is not told about archived threads, side chats, attachments or files.</li></ul></SettingsSection>}
    </>}
  </SettingsPage>;
}

/** For the time away from the computer: an address that gets what the system shows as a notification. */
function Messages({ push, run }: { push: NonNullable<SharingState['push']>; run: (action: string, input: Record<string, unknown>) => Promise<void> }) {
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(false);
  const topic = /^https?:\/\/[^/]+\/(?:.*\/)?[\w-]+$/.test(push.address);
  const used = !!push.address || push.devices.length > 0;
  async function test() {
    setBusy(true); setResult('');
    try { await api.testMessage(); setResult('Sent. It should arrive in a few seconds.'); } catch (e) { setResult(errorMessage(e)); } finally { setBusy(false); }
  }
  // Whoever knows a topic can read it, so its name has to be hard to guess.
  const make = () => { setCode(true); void run('push', { address: `https://ntfy.sh/lmcode-${Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')}` }); };
  return <SettingsSection title="Messages on your phone" description="What this computer shows as a notification also reaches you elsewhere. It names the thread, and says a part of the answer only when your notification settings allow it.">
    <SettingsRow title="Send them to" stacked description={push.address ? 'Anybody who knows this address can read the messages, so keep it to yourself.' : 'An ntfy topic works with the free ntfy app on every phone. Addresses of Slack, Discord and Gotify work too.'}
      control={id => <span className="sharing-topic"><TextField id={id} label="Send them to" mono wide value={push.address} placeholder="https://ntfy.sh/your-topic" maxLength={1000} onCommit={address => run('push', { address })} />
        {!push.address ? <button type="button" className="secondary" onClick={make}>Make a topic</button> : topic && <button type="button" className="secondary" aria-expanded={code} onClick={() => setCode(!code)}><QrCode size={14} aria-hidden="true" /> Code</button>}</span>} />
    {code && topic && <div className="sharing-link"><Code text={push.address} label="QR code of the topic" /><div><strong>Subscribe on your phone</strong><p>Install the ntfy app, choose Subscribe to topic and enter the name after the last slash, or scan this code with the camera and open it in the app.</p></div></div>}
    {used && <SettingsRow title="Also while LM Code is in front" control={id => <Switch id={id} label="Also while LM Code is in front" checked={push.always} onChange={always => void run('push', { always })} />} />}
    {used && <div className="preference-row sharing-make"><span role="status" data-bad={!!push.problem || undefined}>{result || push.problem}</span><button type="button" className="secondary" disabled={busy} onClick={() => void test()}>{busy ? 'Sending…' : 'Send a test'}</button></div>}
  </SettingsSection>;
}
