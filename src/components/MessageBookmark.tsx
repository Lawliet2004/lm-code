import { Bookmark } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BROWSE_BOOKMARKS, saveBookmark, useBookmarkName } from '../lib/bookmarks';
import type { Message } from '../lib/types';

export function MessageBookmark({ message }: { message: Message }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { conversationId, id } = message;
  const name = useBookmarkName(conversationId, id);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (editing) dialog.current?.showModal(); }, [editing]);
  function update(label?: string) {
    try {
      saveBookmark(conversationId, id, label);
      setError('');
      dialog.current?.close();
    } catch { setError('Unable to save bookmarks on this device.'); }
  }
  const title = name ? 'Edit bookmark' : 'Bookmark message';
  return <>
    <button type="button" className={`icon-button ${message.role === 'user' ? 'message-user-action' : 'message-action-icon'}`}
      aria-label={title} title={name ? `Bookmarked: ${name}` : 'Bookmark message to come back to it'} onClick={() => setEditing(true)}>
      <Bookmark size={15} fill={name ? 'currentColor' : 'none'} />
    </button>
    {editing && <dialog onClose={() => { setEditing(false); setError(''); }} className="bookmark-dialog" aria-label="Message bookmark" ref={dialog}>
      <form onSubmit={event => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get('name')).trim();
        if (value) update(value); else setError('Enter a bookmark name.');
      }}>
        <label>Bookmark name<input key={name} required maxLength={100} name="name" defaultValue={name ?? ''} /></label>
        <p>Marks this place in the thread. <button type="button" className="bookmark-browse" onClick={() => { dialog.current?.close(); window.dispatchEvent(new Event(BROWSE_BOOKMARKS)); }}>Browse all bookmarks</button> to find it again.</p>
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
