import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ArchiveSettings } from './ArchiveSettings';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm }));

const thread = (id: string, title: string, updatedAt = 10) => ({ id, title, updatedAt, providerId: null, modelId: null, providerSelectionRequired: false });
const archived = { archived: true, projectId: null, pinned: false };
const section = (name: RegExp) => within(screen.getByRole('region', { name }));
beforeEach(() => confirm.mockReset());

it('keeps archived threads and Trash apart, and deletes permanently only from Trash', async () => {
  const restore = vi.fn();
  const trash = vi.fn();
  const erase = vi.fn();
  render(<ArchiveSettings onUnarchive={restore} onTrash={trash} onDelete={erase}
    conversations={[thread('a', 'Notes'), thread('b', 'Old plan'), thread('c', 'Newer plan')]}
    workspaceIndex={{ projects: [], tasks: { a: archived, b: { ...archived, trashedAt: 10 }, c: { ...archived, trashedAt: 20 } } }} />);
  const kept = section(/^Archived threads \(1\)/);
  expect(kept.getByText('Notes')).toBeVisible();
  expect(kept.queryByText(/Delete permanently/)).toBeNull();
  await act(async () => { fireEvent.click(kept.getByRole('button', { name: 'Move Notes to Trash' })); });
  expect(trash).toHaveBeenCalledWith('a');

  const bin = section(/^Trash \(2\)/);
  expect(bin.getAllByText(/plan$/).map(node => node.textContent)).toEqual(['Newer plan', 'Old plan']);
  expect(bin.queryByText(/Move to Trash/)).toBeNull();
  await act(async () => { fireEvent.click(bin.getByRole('button', { name: 'Restore Old plan' })); });
  expect(restore).toHaveBeenCalledWith('b');

  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const remove = bin.getByRole('button', { name: 'Delete Old plan permanently' });
  await act(async () => { fireEvent.click(remove); });
  expect(erase).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(remove); });
  expect(erase).toHaveBeenCalledWith(['b']);
});

it('lists a long archive in steps and finds a thread that is not shown yet', () => {
  const conversations = Array.from({ length: 45 }, (_, i) => thread(`c${i}`, `Thread ${i}`, i));
  const tasks = Object.fromEntries(conversations.map(item => [item.id, archived]));
  render(<ArchiveSettings conversations={conversations} workspaceIndex={{ projects: [], tasks }} onUnarchive={vi.fn()} />);
  expect(screen.getAllByText('Restore')).toHaveLength(30);
  fireEvent.click(screen.getByText('Show more'));
  expect(screen.getAllByText('Restore')).toHaveLength(45);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'thread 44' } });
  expect(screen.getAllByText('Restore')).toHaveLength(1);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } });
  expect(screen.getByRole('status')).toHaveTextContent('Nothing here matches');
  expect(screen.getByText('Trash is empty.')).toBeVisible();
});
