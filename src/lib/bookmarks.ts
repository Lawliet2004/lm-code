import { useSyncExternalStore } from 'react';

export interface Bookmark { id: string; name: string }
export interface SavedBookmark extends Bookmark { conversationId: string }

/** Asks the window to show the bookmarks of every thread. */
export const BROWSE_BOOKMARKS = 'lmcode-browse-bookmarks';
const PREFIX = 'lmcode:bookmarks:';
const NONE: Bookmark[] = [];
/** Parsed rows with the text they came from. Another window may write at any
 * time, so the saved text decides whether a parsed copy is still good. */
const parsed = new Map<string, { raw: string; rows: Bookmark[] }>();

function parse(raw: string): Bookmark[] {
  try {
    const rows = JSON.parse(raw);
    return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && typeof row?.name === 'string') : NONE;
  } catch { return NONE; }
}

export function bookmarks(conversationId: string): Bookmark[] {
  let raw: string | null;
  try { raw = localStorage.getItem(PREFIX + conversationId); } catch { return NONE; }
  if (!raw) return NONE;
  const known = parsed.get(conversationId);
  if (known?.raw === raw) return known.rows;
  const rows = parse(raw);
  if (parsed.size >= 20) parsed.delete(parsed.keys().next().value!);
  parsed.set(conversationId, { raw, rows });
  return rows;
}

/** Bookmarks of every thread, in the order each thread's were made. */
export function allBookmarks(): SavedBookmark[] {
  const found: SavedBookmark[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const conversationId = key.slice(PREFIX.length);
      for (const row of parse(localStorage.getItem(key) ?? '')) found.push({ ...row, conversationId });
    }
  } catch { /* Storage is unavailable, so nothing was saved. */ }
  return found;
}

const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const onStorage = (event: StorageEvent) => { if (event.key === null || event.key.startsWith(PREFIX)) notify(); };

/** Reports changes made here and in other windows. */
export function subscribeBookmarks(listener: () => void) {
  if (!listeners.size) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('storage', onStorage);
  };
}

/** Saves, renames or, without a name, removes a bookmark. Throws when this
 * device cannot store it. */
export function saveBookmark(conversationId: string, id: string, name?: string) {
  const current = bookmarks(conversationId);
  const rows = !name ? current.filter(row => row.id !== id)
    : current.some(row => row.id === id) ? current.map(row => row.id === id ? { id, name } : row)
    : [...current, { id, name }];
  if (rows.length) localStorage.setItem(PREFIX + conversationId, JSON.stringify(rows));
  else localStorage.removeItem(PREFIX + conversationId);
  notify();
}

export function useBookmarkName(conversationId: string, id: string) {
  return useSyncExternalStore(subscribeBookmarks, () => bookmarks(conversationId).find(row => row.id === id)?.name);
}
