import { Bookmark } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Message } from '../lib/types';

type Entry = { id: string; name: string };
const key = (id: string) => 'lmcode:bookmarks:' + id;
const cache = new Map<string, Entry[]>();

export function bookmarks(id: string): Entry[] {
  const existing = cache.get(id);
  if (existing) return existing;
  try {
    const rows = JSON.parse(localStorage.getItem(key(id)) ?? '[]');
    const valid = Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && typeof row?.name === 'string') : [];
    if (cache.size >= 20) cache.delete(cache.keys().next().value!);
    cache.set(id, valid);
    return valid;
  } catch { return []; }
}

export function MessageBookmark({ message }: { message: Message }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { conversationId, id } = message;
  const [name, setName] = useState(() => bookmarks(conversationId).find(item => item.id === id)?.name);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (editing) dialog.current?.showModal(); }, [editing]);
  function update(label?: string) {
    const rows = bookmarks(conversationId).filter(item => item.id !== id);
    if (label) rows.push({ id, name: label });
    try {
      if (rows.length) localStorage.setItem(key(conversationId), JSON.stringify(rows));
      else localStorage.removeItem(key(conversationId));
      cache.set(conversationId, rows);
      setName(label);
      setError('');
      dialog.current?.close();
    } catch { setError('Unable to save bookmarks on this device.'); }
  }
  const title = name ? 'Edit bookmark' : 'Bookmark message';
  return <>
    <button type="button" className={`icon-button ${message.role === 'user' ? 'message-user-action' : 'message-action-icon'}`}
      aria-label={title} title={name ?? title} onClick={() => setEditing(true)}>
      <Bookmark size={15} fill={name ? 'currentColor' : 'none'} />
    </button>
    {editing && <dialog onClose={() => { setEditing(false); setError(''); }} className="bookmark-dialog" aria-label="Message bookmark" ref={dialog}>
      <form onSubmit={event => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get('name')).trim();
        if (value) update(value); else setError('Enter a bookmark name.');
      }}>
        <label>Bookmark name<input key={name} required maxLength={100} name="name" defaultValue={name ?? ''} /></label>
        <p>Find saved messages in the command palette.</p>
        {error && <p role="alert">{error}</p>}
        <div className="field-row">
          {name && <button type="button" className="secondary" onClick={() => update()}>Remove</button>}
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="primary">Save bookmark</button>
        </div>
      </form>
    </dialog>}
  </>;
}
