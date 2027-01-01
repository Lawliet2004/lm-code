import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { ArchiveSettings } from './ArchiveSettings';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm }));

const thread = (id: string, title: string, updatedAt = 10) => ({ id, title, updatedAt, providerId: null, modelId: null, providerSelectionRequired: false });
const archived = { archived: true, projectId: null, pinned: false };
beforeEach(() => confirm.mockReset());

it('keeps archived threads and Trash apart, and deletes for good only from Trash', async () => {
  const user = userEvent.setup();
  const restore = vi.fn(async () => {}), trash = vi.fn(async () => {}), erase = vi.fn();
  render(<ArchiveSettings onUnarchive={restore} onTrash={trash} onDelete={erase}
    conversations={[thread('a', 'Notes'), thread('b', 'Old plan'), thread('c', 'Newer plan')]}
    workspaceIndex={{ projects: [], tasks: { a: archived, b: { ...archived, trashedAt: 10 }, c: { ...archived, trashedAt: 20 } } }} />);
  const kept = within(screen.getByRole('list', { name: 'Archived threads' }));
  expect(kept.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /for good/ })).toBeNull();
  await user.click(kept.getByRole('button', { name: 'Move Notes to Trash' }));
  expect(trash).toHaveBeenCalledWith('a');

  await user.click(screen.getByRole('radio', { name: 'Trash 2' }));
  const bin = within(screen.getByRole('list', { name: 'Threads in Trash' }));
  expect(bin.getAllByText(/plan$/).map(node => node.textContent)).toEqual(['Newer plan', 'Old plan']);
  await user.click(bin.getByRole('button', { name: 'Restore Old plan' }));
  expect(restore).toHaveBeenCalledWith('b');

  confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
  await user.click(bin.getByRole('button', { name: 'Delete Old plan for good' }));
  expect(erase).not.toHaveBeenCalled();
  await user.click(bin.getByRole('button', { name: 'Delete Old plan for good' }));
  expect(erase).toHaveBeenLastCalledWith(['b']);
  await user.click(screen.getByRole('button', { name: 'Empty Trash' }));
  expect(erase).toHaveBeenLastCalledWith(['c', 'b']);
});

it('works on several threads at once and stays with one project', async () => {
  const user = userEvent.setup();
  const restore = vi.fn(async () => {});
  const projects = [{ id: 'p', name: 'Shop', path: '/shop' }, { id: 'q', name: 'Blog', path: '/blog' }];
  render(<ArchiveSettings onUnarchive={restore} conversations={[thread('a', 'Cart', 3), thread('b', 'Post', 2), thread('c', 'Prices', 1)]}
    workspaceIndex={{ projects, tasks: { a: { ...archived, projectId: 'p' }, b: { ...archived, projectId: 'q' }, c: { ...archived, projectId: 'p' } } }} />);
  await user.click(screen.getByRole('combobox', { name: 'Project' }));
  await user.click(screen.getByRole('option', { name: /Shop/ }));
  expect(screen.queryByText('Post')).toBeNull();
  await user.click(screen.getByRole('checkbox', { name: 'Select all 2' }));
  await user.click(screen.getByRole('checkbox', { name: 'Select Prices' }));
  expect(screen.getByText('1 thread selected')).toBeInTheDocument();
  await user.click(screen.getByRole('checkbox', { name: 'Select Prices' }));
  await user.click(screen.getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(restore.mock.calls).toEqual([['a'], ['c']]));
});

it('lists a long archive in steps and finds a thread that is not shown yet', async () => {
  const conversations = Array.from({ length: 65 }, (_, i) => thread(`c${i}`, `Thread ${i}`, i));
  const tasks = Object.fromEntries(conversations.map(item => [item.id, archived]));
  render(<ArchiveSettings conversations={conversations} workspaceIndex={{ projects: [], tasks }} onUnarchive={vi.fn()} />);
  expect(screen.getAllByRole('button', { name: /^Restore Thread/ })).toHaveLength(40);
  fireEvent.click(screen.getByText('Show more'));
  expect(screen.getAllByRole('button', { name: /^Restore Thread/ })).toHaveLength(65);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'thread 14' } });
  await waitFor(() => expect(screen.getAllByRole('button', { name: /^Restore Thread/ })).toHaveLength(1));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } });
  expect(await screen.findByText(/Nothing here matches/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Trash' }));
  expect(screen.getByText('Trash is empty')).toBeVisible();
});
