import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, type SharingState } from '../lib/api';
import { formatSoon } from '../lib/clock';
import { SharingLink } from './SharingLink';
import { GUEST_SCOPES } from './SharingSettings';
import { ConfirmButton } from './ui/ConfirmButton';
import { Choice } from './ui/Fields';
import './GuestDialog.css';

const LASTS = [{ value: '1', label: 'An hour' }, { value: '24', label: 'A day' }, { value: '168', label: 'A week' }] as const;

/** A link to one thread for somebody else. */
export function GuestDialog({ thread, title, onClose }: { thread: string; title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<SharingState>();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'suggest'>('read');
  const [hours, setHours] = useState<(typeof LASTS)[number]['value']>('24');
  const [invite, setInvite] = useState<{ code: string; until: number }>();
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const open = useRef(invite);
  open.current = invite;
  const guests = state?.sessions.filter(session => session.only === thread) ?? [];
  const known = useRef(0);
  const read = useCallback(() => api.sharing('status').then(next => {
    // The link is used up once the guest is there.
    const there = next.sessions.filter(session => session.only === thread).length;
    if (open.current && there > known.current) setInvite(undefined);
    known.current = there;
    setState(next);
  }, e => setError(errorMessage(e))), [thread]);
  useEffect(() => {
    void read();
    const stop = api.onSharingChanged(() => void read());
    return () => { void stop.then(off => off(), () => {}); if (open.current) void api.sharing('withdraw').catch(() => {}); };
  }, [read]);
  async function run(task: () => Promise<unknown>) { setError(''); try { await task(); await read(); } catch (e) { setError(errorMessage(e)); } }

  return <dialog ref={dialog} className="private-values guest-dialog" aria-labelledby="guest-title" onCancel={onClose} onKeyDown={event => event.stopPropagation()}>
    <header><h2 id="guest-title">Share “{title}” with a guest</h2><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button></header>
    {state && !state.on ? <>
      <p>Guests open the thread on a page of this computer. That page is off. Turning it on lets nobody in without a link from you.</p>
      <footer><button type="button" className="primary" onClick={() => void run(() => api.sharing('set', { on: true }))}>Turn it on</button></footer>
    </> : invite && state ? <SharingLink invite={invite} state={state} onOver={() => setInvite(undefined)} onCancel={() => { setInvite(undefined); void api.sharing('withdraw').catch(() => {}); }} />
    : state && <form onSubmit={event => { event.preventDefault(); void run(async () => setInvite(await api.sharingInvite(scope, { thread, hours: Number(hours), name: name.trim() }))); }}>
      <p>They see the messages of this thread and what agents answer, also what comes later. Files, other threads and requests for permission stay hidden.</p>
      <label className="guest-row"><span>Name</span><input type="text" value={name} maxLength={60} placeholder="Who it is for" onChange={event => setName(event.target.value)} /></label>
      <div className="guest-row"><span>They may</span><Choice label="They may" value={scope} options={GUEST_SCOPES} onChange={setScope} /></div>
      <div className="guest-row"><span>For</span><Choice label="For" value={hours} options={LASTS} onChange={setHours} /></div>
      {scope === 'suggest' && <p>A suggestion waits above your message box. You decide whether it is sent.</p>}
      <footer><button type="button" className="secondary" onClick={onClose}>Close</button><button className="primary" disabled={!state.listening}>Make a link</button></footer>
    </form>}
    {guests.length > 0 && <ul aria-label="Guests of this thread">{guests.map(guest => <li key={guest.id}><strong>{guest.name}</strong><small>{guest.scope === 'suggest' ? 'reads and suggests' : 'reads'}{guest.until ? ` until ${formatSoon(guest.until)}` : ''}</small>
      <ConfirmButton label="End" confirm="End the visit?" onConfirm={() => void run(() => api.sharing('revoke', { id: guest.id }))} /></li>)}</ul>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
