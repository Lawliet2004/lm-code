import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { BookmarkedMessage } from '../lib/types';

const bookmarkedMessages = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ api: { bookmarkedMessages }, errorMessage: String }));
import { bookmarks } from '../lib/bookmarks';
import { BookmarksDialog } from './BookmarksDialog';

const thread = (id: string, title: string) => ({ id, title, updatedAt: 1, providerId: null, modelId: null, providerSelectionRequired: false });
const task = { archived: false, pinned: false };
const threads = [thread('a', 'Release notes'), thread('b', 'New conversation'), thread('gone', 'In the Trash')];
const workspace = {
  projects: [{ id: 'p', name: 'Website', path: '/web' }],
  tasks: { a: { ...task, projectId: 'p' }, b: { ...task, projectId: null }, gone: { ...task, projectId: null, trashedAt: 5 } },
};
const texts: Record<string, string> = { a1: 'Run the migration first', b1: 'Tokens expire after an hour', gone1: 'Hidden' };

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
});
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('lmcode:bookmarks:a', JSON.stringify([{ id: 'a1', name: 'Deploy steps' }, { id: 'a2', name: 'Lost one' }]));
  localStorage.setItem('lmcode:bookmarks:b', JSON.stringify([{ id: 'b1', name: 'Auth' }]));
  localStorage.setItem('lmcode:bookmarks:gone', JSON.stringify([{ id: 'gone1', name: 'Trashed' }]));
  bookmarkedMessages.mockReset().mockImplementation(async (ids: string[], query: string) => ids.filter(id => texts[id]).map((id): BookmarkedMessage => ({
    messageId: id, conversationId: id[0], role: 'assistant', createdAt: 1, excerpt: texts[id], matched: Boolean(query) && texts[id].toLowerCase().includes(query.toLowerCase()),
  })));
});
function show(blocked: (id: string) => string | undefined = () => undefined) {
  const onOpen = vi.fn();
  const onClose = vi.fn();
  render(<BookmarksDialog threads={threads} workspace={workspace} blocked={blocked} onOpen={onOpen} onClose={onClose} />);
  return { onOpen, onClose, search: screen.getByRole('searchbox', { name: 'Search bookmarks' }) };
}

it('lists bookmarks of every open thread and opens the message', async () => {
  const { onOpen, onClose } = show();
  const release = screen.getByRole('region', { name: 'Release notes' });
  expect(within(release).getByText('Website')).toBeInTheDocument();
  expect(await screen.findByText('Run the migration first')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'New thread' })).toBeInTheDocument();
  expect(screen.queryByText('Trashed')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('3 bookmarks in 2 threads');
  // Its message is gone, so there is nowhere to go. It can still be removed.
  expect(screen.getByRole('button', { name: /^Lost one/ })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: /^Auth/ }));
  expect(onClose).toHaveBeenCalled();
  expect(onOpen).toHaveBeenCalledWith('b', 'b1');
});

it('searches names, threads, projects and the messages themselves', async () => {
  const { onOpen, search } = show();
  await userEvent.type(search, 'website deploy');
  expect(screen.getByText('Deploy steps')).toBeInTheDocument();
  expect(screen.queryByText('Auth')).toBeNull();
  await userEvent.clear(search);
  await userEvent.type(search, 'expire after');
  expect(await screen.findByText('Auth')).toBeInTheDocument();
  expect(screen.queryByText('Deploy steps')).toBeNull();
  await userEvent.keyboard('{Enter}');
  expect(onOpen).toHaveBeenCalledWith('b', 'b1');
  await userEvent.clear(search);
  await userEvent.type(search, 'nothing like this');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No bookmarks match'));
});

it('renames and removes, and follows changes from other windows', async () => {
  show();
  await screen.findByText('Run the migration first');
  await userEvent.click(screen.getByRole('button', { name: 'Rename bookmark Auth' }));
  const field = screen.getByRole('textbox', { name: 'Bookmark name' });
  await userEvent.clear(field);
  await userEvent.type(field, 'Sign-in{Enter}');
  expect(bookmarks('b')).toEqual([{ id: 'b1', name: 'Sign-in' }]);
  await userEvent.click(screen.getByRole('button', { name: 'Remove bookmark Lost one' }));
  expect(screen.queryByText('Lost one')).toBeNull();
  act(() => {
    localStorage.setItem('lmcode:bookmarks:b', '[]');
    window.dispatchEvent(new StorageEvent('storage', { key: 'lmcode:bookmarks:b' }));
  });
  expect(screen.queryByText('Sign-in')).toBeNull();
});

it('explains why a thread cannot be opened and moves with the arrow keys', async () => {
  const { search } = show(id => id === 'a' ? 'Wait for the current work to finish' : undefined);
  await screen.findByText('Run the migration first');
  expect(screen.getByRole('button', { name: /^Deploy steps/ })).toHaveAttribute('title', 'Wait for the current work to finish');
  search.focus();
  await userEvent.keyboard('{ArrowDown}');
  expect(screen.getByRole('button', { name: /^Auth/ })).toHaveFocus();
  await userEvent.keyboard('{ArrowUp}');
  expect(search).toHaveFocus();
});
