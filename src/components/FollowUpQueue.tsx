import { protectPaste } from '../lib/contextTransfer';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Clock, Pencil, Send, X } from 'lucide-react';
import type { FollowUp } from '../hooks/useSessionRuns';
import { editablePrompt, promptPreviewText } from '../lib/attachments';

interface Props {
  items: readonly FollowUp[];
  paused: boolean;
  disabled: boolean;
  warning?: string;
  reason?: string;
  onPause: () => void;
  onResume?: () => void;
  onSteer?: (item: FollowUp) => void;
  onChange: (items: FollowUp[]) => void;
}

export function FollowUpQueue({ items, paused, disabled, warning, reason, onPause, onResume, onChange, onSteer }: Props) {
  const [editing, setEditing] = useState<FollowUp | null>(null);
  const [pasteNotice, setPasteNotice] = useState('');
  const [text, setText] = useState('');
  const move = (index: number, step: number) => {
    const next = [...items];
    const target = index + step;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return <section className="follow-up-queue" aria-label="Queued messages">
    <div className="queue-header">
      <Clock size={13} aria-hidden="true" />
      <span role="status">{paused ? 'Queue paused' : 'Queued for this thread'} · {items.length}</span>
      {paused
        ? <button type="button" className="secondary" disabled={disabled || Boolean(editing)} onClick={onResume}>Resume queue</button>
        : <button type="button" className="secondary" onClick={onPause}>Pause queue</button>}
    </div>
    {paused && reason && <p>{reason}</p>}
    {warning && <p role="alert">{warning}</p>}
    {items.map((item, i) => <div className="queued-message-banner" key={i}>
      {editing === item ? <>
        {pasteNotice && <p role="status">{pasteNotice}</p>}
        <textarea onPaste={event => protectPaste(event, setText, setPasteNotice)} aria-label="Edit queued message" value={text} autoFocus
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape') setEditing(null);
          }} />
        <button type="button" className="secondary" disabled={!text.trim()} onClick={() => {
          const content = editablePrompt(item.content).replace(text.trim());
          onChange(items.map(entry => entry === item ? { ...entry, content } : entry));
          setEditing(null);
        }}>Save edit</button>
        <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
      </> : <>
        <span className="queued-message-text">
          {i === 0 ? item.steer ? 'Sending next' : 'Queued next' : i + 1}: {promptPreviewText(item.content).slice(0, 160)}
        </span>
        {onSteer && !item.content.startsWith('{"kind":"lmcode-attachments-v1"') &&
          <button type="button" className="icon-button" title="Steer the running turn with this message"
            aria-label={`Steer with queued message ${i + 1}`} disabled={disabled || !!editing}
            onClick={() => onSteer(item)}><Send size={13} /></button>}
        {items.length > 1 && <>
          <button type="button" className="icon-button" disabled={i === 0} aria-label={`Move queued message ${i + 1} up`} onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
          <button type="button" className="icon-button" disabled={i === items.length - 1} aria-label={`Move queued message ${i + 1} down`} onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
        </>}
        <button type="button" className="icon-button" aria-label={`Edit queued message ${i + 1}`} disabled={Boolean(editing)}
          onClick={() => { onPause(); setPasteNotice(''); setText(editablePrompt(item.content).text); setEditing(item); }}><Pencil size={13} /></button>
        <button type="button" className="icon-button" aria-label={i ? `Cancel queued message ${i + 1}` : 'Cancel queued message'}
          onClick={() => onChange(items.filter((_, index) => index !== i))}><X size={13} /></button>
      </>}
    </div>)}
  </section>;
}
