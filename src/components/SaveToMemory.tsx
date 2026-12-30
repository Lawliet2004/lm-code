import { BookCheck, NotebookPen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { Message } from '../lib/types';

/** Save a reviewed excerpt of an answer. Nothing is generated or sent. */
export function SaveToMemory({ message }: { message: Message }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (editing) dialog.current?.showModal(); }, [editing]);
  if (!nativeAvailable) return null;
  const title = saved ? 'Saved to project memory' : 'Save to project memory';
  const Icon = saved ? BookCheck : NotebookPen;
  async function save(form: FormData) {
    setBusy(true);
    setError('');
    try {
      const symbols = String(form.get('symbols')).split(',').map(item => item.trim()).filter(Boolean);
      await api.memorySaveSummary(message.conversationId, String(form.get('title')), String(form.get('body')), [message.id], symbols);
      setSaved(true);
      dialog.current?.close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" className="icon-button message-action-icon" aria-label={title}
      title={saved ? title : 'Save a summary to project memory for later threads'} onClick={() => setEditing(true)}>
      <Icon size={15} />
    </button>
    {editing && <dialog ref={dialog} className="bookmark-dialog memory-dialog" aria-label="Save to project memory"
      onClose={() => { setEditing(false); setError(''); }}>
      <form onSubmit={event => { event.preventDefault(); void save(new FormData(event.currentTarget)); }}>
        <label>Title<input name="title" required maxLength={150} placeholder="What was decided" /></label>
        <label>Summary<textarea name="body" required rows={8} maxLength={7000} defaultValue={message.content.slice(0, 7000)} /></label>
        <label>Files or symbols, separated by commas<input name="symbols" maxLength={1000} /></label>
        <p>Edit this down to what matters later. It stays on this device and is deleted with this thread.</p>
        {error && <p role="alert">{error}</p>}
        <div className="field-row">
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="primary" disabled={busy}>Save</button>
        </div>
      </form>
    </dialog>}
  </>;
}
