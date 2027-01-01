import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import type { Message } from '../lib/types';
import { AudiencePicker, type Target } from './People';
import { DesktopSession } from './settings';
import { Modal, Problem } from './ui';
import { native } from './native';
import { OptionSelect } from '../components/ui/OptionSelect';

export interface ShareInput {
  conversationId: string;
  messageIds: string[];
  title: string;
  audience: string[];
  projectId: string | null;
  expiresInDays: number;
  confirmed: boolean;
}
/** Share a copy of chosen messages. Nothing is chosen that the user cannot see here. */
export default function ShareDialog({ conversationId, title, onClose, onShared }: { conversationId: string; title: string; onClose: () => void; onShared: (message: string) => void }) {
  return <DesktopSession><ShareForm conversationId={conversationId} title={title} onClose={onClose} onShared={onShared} /></DesktopSession>;
}

const ROLE = { user: 'You', assistant: 'Assistant', tool: 'Tool result' };

function ShareForm({ conversationId, title, onClose, onShared }: { conversationId: string; title: string; onClose: () => void; onShared: (message: string) => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [name, setName] = useState(title);
  const [audience, setAudience] = useState<Target[]>([]);
  const [days, setDays] = useState(30);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.messages(conversationId).then(list => {
      const complete = list.filter(message => message.content.trim() && message.status !== 'streaming');
      setMessages(complete);
      // Tool results can hold file contents, so they start unselected.
      setChosen(complete.filter(message => message.role !== 'tool').map(message => message.id));
    }, e => setError(errorMessage(e)));
  }, [conversationId]);
  const send = async (confirmed: boolean) => {
    setBusy(true);
    setError('');
    try {
      const answer = await native.share({ conversationId, messageIds: chosen, title: name.trim(), audience: audience.map(item => item.id), projectId: null, expiresInDays: days, confirmed });
      if (answer.ok) { onShared('Shared with your organization. You can end access at any time in Settings.'); onClose(); return; }
      if (answer.error?.confirm && !confirmed) setConfirm(answer.error.message);
      else setError(answer.error?.message ?? 'The thread could not be shared.');
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };
  return (
      <Modal title="Share with your organization" wide onClose={onClose}>
        <p className="ent-note">People you choose can read a copy of the selected messages. Later messages are not shared.</p>
        <div className="ent-field"><label htmlFor="share-title">Title</label><input id="share-title" maxLength={200} value={name} onChange={event => setName(event.target.value)} /></div>
        <AudiencePicker value={audience} onChange={setAudience} />
        <div className="ent-field"><label htmlFor="share-days">Access ends after</label>
          <OptionSelect id="share-days" label="Access ends after" value={String(days)} onChange={next => setDays(Number(next))}>{[1, 7, 30, 90].map(count => <option key={count} value={String(count)}>{count === 1 ? '1 day' : `${count} days`}</option>)}</OptionSelect></div>
        <fieldset className="ent-field"><legend>Messages ({chosen.length} selected)</legend>
          {messages === null && !error && <p role="status">Loading…</p>}
          <div className="ent-options">{(messages ?? []).map(message => (
            <label key={message.id}><input type="checkbox" checked={chosen.includes(message.id)} onChange={event => { setConfirm(''); setChosen(old => event.target.checked ? [...old, message.id] : old.filter(id => id !== message.id)); }} />
              <span><b>{ROLE[message.role]}</b> {message.content.slice(0, 140)}{message.content.length > 140 && '…'}</span></label>
          ))}</div>
        </fieldset>
        {confirm && <Problem text={confirm} />}
        {error && <Problem text={error} />}
        <div className="ent-modal-actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="primary" disabled={busy || !chosen.length || !audience.length || !name.trim()} onClick={() => void send(!!confirm)}>{busy ? 'Sharing…' : confirm ? 'Share anyway' : 'Share'}</button>
        </div>
      </Modal>
  );
}
