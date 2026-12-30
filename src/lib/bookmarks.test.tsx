import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { allBookmarks, bookmarks, saveBookmark, subscribeBookmarks, useBookmarkName } from './bookmarks';

const KEY = 'lmcode:bookmarks:chat';
/** What another window of the app does: it writes, and this one is told. */
function writeElsewhere(rows: unknown) {
  localStorage.setItem(KEY, JSON.stringify(rows));
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
}
beforeEach(() => localStorage.clear());

it('shows and keeps bookmarks another window made', () => {
  const Name = () => <p>{useBookmarkName('chat', 'm1') ?? 'none'}</p>;
  render(<Name />);
  saveBookmark('chat', 'm0', 'Mine');
  expect(screen.getByText('none')).toBeInTheDocument();
  act(() => writeElsewhere([{ id: 'm0', name: 'Mine' }, { id: 'm1', name: 'Theirs' }]));
  expect(screen.getByText('Theirs')).toBeInTheDocument();

  // Saving here must not write over what the other window added.
  act(() => saveBookmark('chat', 'm2', 'Later'));
  expect(bookmarks('chat').map(row => row.name)).toEqual(['Mine', 'Theirs', 'Later']);
});

it('reads the saved text even before any event arrives', () => {
  saveBookmark('chat', 'm0', 'Mine');
  localStorage.setItem(KEY, JSON.stringify([{ id: 'm1', name: 'Theirs' }, { id: 5 }]));
  expect(bookmarks('chat')).toEqual([{ id: 'm1', name: 'Theirs' }]);
  expect(bookmarks('chat')).toBe(bookmarks('chat'));
  localStorage.setItem(KEY, 'not json');
  expect(bookmarks('chat')).toEqual([]);
});

it('renames in place, removes, and lists every thread', () => {
  const changed = vi.fn();
  const stop = subscribeBookmarks(changed);
  saveBookmark('chat', 'm0', 'One');
  saveBookmark('chat', 'm1', 'Two');
  saveBookmark('other', 'm9', 'Elsewhere');
  saveBookmark('chat', 'm0', 'First');
  localStorage.setItem('lmcode:queue:chat', '[]');
  expect(allBookmarks().sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { conversationId: 'chat', id: 'm0', name: 'First' },
    { conversationId: 'chat', id: 'm1', name: 'Two' },
    { conversationId: 'other', id: 'm9', name: 'Elsewhere' },
  ]);
  saveBookmark('other', 'm9');
  expect(localStorage.getItem('lmcode:bookmarks:other')).toBeNull();
  expect(changed).toHaveBeenCalledTimes(5);
  stop();
});
