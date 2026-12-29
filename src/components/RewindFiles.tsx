import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import type { RewindPlan } from '../lib/types';

const count = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

/** Reviews, then puts files back to just before one message. */
export function RewindFiles({ conversationId, messageId, onEdit, onClose }: {
  conversationId: string; messageId: string; onEdit?: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<RewindPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ changed: number; failed: { path: string; reason: string }[] } | null>(null);
  const live = useRef(true);
  async function review() {
    setError('');
    try {
      const next = await api.rewindPreview(conversationId, messageId);
      if (live.current) setPlan(next);
    } catch (e) { if (live.current) { setPlan(null); setError(errorMessage(e)); } }
  }
  useEffect(() => {
    live.current = true;
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    void review();
    return () => { live.current = false; };
  }, [conversationId, messageId]);
  async function apply() {
    if (!plan) return;
    setBusy(true);
    try {
      const result = await api.rewindApply(conversationId, messageId, plan.token);
      if (live.current) setDone(result);
    } catch (e) {
      const message = errorMessage(e);
      await review();
      if (live.current) setError(message);
    } finally { if (live.current) setBusy(false); }
  }
  const total = plan ? plan.restore.length + plan.remove.length : 0;
  return <dialog ref={dialog} className="private-values rewind-files" aria-labelledby="rewind-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <form onSubmit={event => { event.preventDefault(); void apply(); }}>
      <header><h2 id="rewind-title">Rewind files to before this message</h2>
        <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button></header>
      {error && <p role="alert">{error}</p>}
      {done ? <>
        <p role="status">{count(done.changed)} put back. To undo this, open Snapshots in Thread details.</p>
        <Files title="Could not put back" items={done.failed} />
      </> : plan ? <>
        <p>{total ? `Undoes file changes from ${plan.turns} turn${plan.turns === 1 ? '' : 's'}, including your own edits made while a turn was running. The current versions are saved first.`
          : 'No files need to be put back.'}</p>
        <Files title="Restore earlier version" items={plan.restore.map(path => ({ path }))} />
        <Files title="Delete, because it did not exist yet" items={plan.remove.map(path => ({ path }))} />
        <Files title="Leave as it is" items={plan.kept} />
        <small>The thread, commits, branches and ignored files do not change.</small>
      </> : !error && <p role="status">Comparing files…</p>}
      <footer>
        {done && onEdit && <button type="button" className="secondary" onClick={() => { onClose(); onEdit(); }}>Edit message in a new thread</button>}
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
        {!done && <button className="primary" disabled={busy || !total}>{busy ? 'Rewinding…' : total ? `Rewind ${count(total)}` : 'Rewind'}</button>}
      </footer>
    </form>
  </dialog>;
}

function Files({ title, items }: { title: string; items: { path: string; reason?: string }[] }) {
  if (!items.length) return null;
  return <section aria-label={title}><h3>{title} ({items.length})</h3>
    <ul>{items.map(item => <li key={item.path}><code>{item.path}</code>{item.reason && <small>{item.reason}</small>}</li>)}</ul></section>;
}
