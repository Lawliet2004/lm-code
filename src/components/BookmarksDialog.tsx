import { Bookmark as BookmarkIcon, Pencil, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { allBookmarks, saveBookmark, subscribeBookmarks, type SavedBookmark } from '../lib/bookmarks';
import { openThreads } from '../lib/paletteCommands';
import { conversationProjectId } from '../lib/projects';
import { formatRelativeTime } from '../lib/relativeTime';
import { historyTitle } from '../lib/threadTitle';
import type { BookmarkedMessage, Conversation, WorkspaceIndex } from '../lib/types';
import './BookmarksDialog.css';

interface Row extends SavedBookmark { thread: string; project: string; message?: BookmarkedMessage }
const SHOWN = 200;

/** Bookmarks of every open thread. Names live in this window's storage; the
 * text comes from the database, so it is searched there. */
export function BookmarksDialog({ threads, workspace, blocked, onOpen, onClose }: {
  threads: Conversation[];
  workspace: WorkspaceIndex;
  /** Why the thread cannot be shown right now. */
  blocked: (conversationId: string) => string | undefined;
  onOpen: (conversationId: string, messageId: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState(allBookmarks);
  const [found, setFound] = useState<{ query: string; messages: Map<string, BookmarkedMessage> }>();
  const [renaming, setRenaming] = useState<string>();
  const [error, setError] = useState('');
  const text = query.trim();

  useEffect(() => { dialog.current?.showModal?.(); }, []);
  useEffect(() => subscribeBookmarks(() => setSaved(allBookmarks())), []);

  // Only the set of messages matters here. A new name needs no other read.
  const ids = useMemo(() => JSON.stringify(saved.map(row => row.id).sort()), [saved]);
  useEffect(() => {
    if (ids === '[]') return;
    let current = true;
    const timer = setTimeout(() => {
      api.bookmarkedMessages(JSON.parse(ids), text)
        .then(rows => { if (current) { setFound({ query: text, messages: new Map(rows.map(row => [row.messageId, row])) }); setError(''); } })
        .catch(e => { if (current) setError(errorMessage(e)); });
    }, text ? 150 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [ids, text]);

  const groups = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const byThread = new Map<string, SavedBookmark[]>();
    for (const row of saved) byThread.set(row.conversationId, [...byThread.get(row.conversationId) ?? [], row]);
    // Threads arrive newest first. Trash and side chats are not among them.
    return openThreads(threads, workspace.tasks).flatMap(item => {
      const project = workspace.projects.find(entry => entry.id === conversationProjectId(workspace, item.id))?.name ?? '';
      const thread = historyTitle(item.title);
      const rows = (byThread.get(item.id) ?? []).map((row): Row => ({ ...row, thread, project, message: found?.messages.get(row.id) }))
        .filter(row => {
          const named = `${row.name} ${thread} ${project}`.toLowerCase();
          return words.every(word => named.includes(word)) || (found?.query === text && row.message?.matched);
        });
      return rows.length ? [{ id: item.id, thread, project, rows }] : [];
    });
  }, [saved, threads, workspace, found, text]);

  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const shown: typeof groups = [];
  for (let room = SHOWN, i = 0; room > 0 && i < groups.length; i++) {
    shown.push({ ...groups[i], rows: groups[i].rows.slice(0, room) });
    room -= groups[i].rows.length;
  }

  function open(row: Row) {
    if (blocked(row.conversationId)) return;
    onClose();
    onOpen(row.conversationId, row.id);
  }
  function change(row: Row, name?: string) {
    try { saveBookmark(row.conversationId, row.id, name); setRenaming(undefined); setError(''); }
    catch { setError('Unable to save bookmarks on this device.'); }
  }
  function move(event: React.KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (event.target instanceof HTMLInputElement && event.target !== input.current) return;
    event.preventDefault();
    const rows = [...list.current?.querySelectorAll<HTMLButtonElement>('.bookmark-open:not(:disabled)') ?? []];
    const from = rows.findIndex(row => row.closest('li')?.contains(document.activeElement));
    const next = from + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) input.current?.focus(); else rows[next]?.focus();
  }

  const status = !saved.length ? 'Nothing is bookmarked yet. Use the bookmark button under a message to save its place.'
    : !total ? text ? `No bookmarks match “${text}”.` : 'The threads with your bookmarks are in the Trash.'
    : total > SHOWN ? `Showing ${SHOWN} of ${total} bookmarks. Keep typing to narrow the list.`
    : `${total} ${total === 1 ? 'bookmark' : 'bookmarks'} in ${groups.length} ${groups.length === 1 ? 'thread' : 'threads'}`;

  return <dialog ref={dialog} className="command-palette bookmarks-dialog" aria-label="Bookmarks" onClose={onClose} onKeyDown={move}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="command-palette-content">
      <label><Search size={18} aria-hidden="true" /><input ref={input} autoFocus type="search" aria-label="Search bookmarks"
        placeholder="Search names, messages, threads and projects…" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          list.current?.querySelector<HTMLButtonElement>('.bookmark-open:not(:disabled)')?.click();
        }} /></label>
      <div className="bookmark-groups" ref={list}>
        {shown.map(group => <section key={group.id} aria-label={group.thread}>
          <h3>{group.thread}{group.project && <small>{group.project}</small>}</h3>
          <ul>{group.rows.map(row => {
            const missing = Boolean(found) && !row.message;
            const reason = missing ? 'This message was deleted.' : blocked(row.conversationId);
            if (renaming === row.id) return <li key={row.id}><form onSubmit={event => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get('name')).trim();
              if (name) change(row, name);
            }}>
              <input autoFocus name="name" required maxLength={100} aria-label="Bookmark name" defaultValue={row.name}
                onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRenaming(undefined); } }} />
              <button className="secondary">Save</button>
            </form></li>;
            return <li key={row.id}>
              <button type="button" className="bookmark-open" disabled={Boolean(reason)} title={reason} onClick={() => open(row)}>
                <BookmarkIcon size={14} aria-hidden="true" />
                <span><strong>{row.name}</strong>
                  <small>{missing ? reason : row.message?.excerpt}</small></span>
                {row.message && <time dateTime={new Date(row.message.createdAt).toISOString()}>{formatRelativeTime(row.message.createdAt)}</time>}
              </button>
              <button type="button" className="icon-button" aria-label={`Rename bookmark ${row.name}`} title="Rename" onClick={() => setRenaming(row.id)}><Pencil size={13} /></button>
              <button type="button" className="icon-button" aria-label={`Remove bookmark ${row.name}`} title="Remove bookmark" onClick={() => change(row)}><Trash2 size={13} /></button>
            </li>;
          })}</ul>
        </section>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <p role="status">{status}</p>
    </div>
  </dialog>;
}
