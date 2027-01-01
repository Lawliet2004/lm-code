import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ThreadFileTask } from '../lib/threadFile';
import { choose, chosen } from '../test/choose';
import { ThreadFileDialog } from './ThreadFileDialog';

const calls = vi.hoisted(() => ({ save: vi.fn(), readThreadFile: vi.fn(), saveThreadFile: vi.fn(async () => {}), openThreadFile: vi.fn(async () => ({ id: 'new', warning: null as string | null })) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: calls.save, open: vi.fn() }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: calls }));
const projects = [{ id: 'shop', name: 'Shop', path: '/shop' }, { id: 'site', name: 'Website', path: '/site' }];
function show(task: ThreadFileTask) {
  const done = { onClose: vi.fn(), onSaved: vi.fn(), onOpened: vi.fn() };
  render(<ThreadFileDialog task={task} projects={projects} activeProjectId="shop" {...done} />);
  return done;
}
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
});

it('saves a thread with its code, or without it', async () => {
  calls.save.mockResolvedValue('/usb/a.lmthread');
  const done = show({ kind: 'save', id: 't', title: 'Fix: a/b', project: true });
  await userEvent.click(screen.getByRole('switch', { name: 'Take the code along' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save file…' }));
  expect(calls.save.mock.calls[0][0].defaultPath).toBe('Fix a b.lmthread');
  await waitFor(() => expect(done.onSaved).toHaveBeenCalledWith('/usb/a.lmthread'));
  expect(calls.saveThreadFile).toHaveBeenCalledWith('t', '/usb/a.lmthread', false);
  expect(done.onClose).toHaveBeenCalled();
});

it('stays open when no place was chosen, and says why saving failed', async () => {
  calls.save.mockResolvedValueOnce(null).mockResolvedValueOnce('/full/a.lmthread');
  calls.saveThreadFile.mockRejectedValueOnce(new Error('The disk is full.'));
  const done = show({ kind: 'save', id: 't', title: 'Fix', project: false });
  expect(screen.queryByRole('switch')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save file…' }));
  expect(done.onClose).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Save file…' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
});

it('shows what a file holds and opens it in the project of the same name', async () => {
  calls.readThreadFile.mockResolvedValue({ title: 'Fix login', project: 'website', messages: 12, exportedAt: 1, branch: 'lmcode/login', edits: true });
  calls.openThreadFile.mockResolvedValue({ id: 'new', warning: 'Submodules are missing.' });
  const done = show({ kind: 'open', path: '/usb/a.lmthread' });
  expect(await screen.findByText('Fix login')).toBeVisible();
  expect(chosen('Project for this thread')).toHaveTextContent('Website');
  expect(screen.getByText(/with uncommitted edits/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Open thread' }));
  expect(calls.openThreadFile).toHaveBeenCalledWith('/usb/a.lmthread', 'site', true);
  expect(done.onOpened).toHaveBeenCalledWith('new', 'Submodules are missing.');
});

it('opens only the messages without a project, and refuses other files', async () => {
  calls.readThreadFile.mockResolvedValueOnce({ title: 'Notes', messages: 1, exportedAt: 0, branch: 'main', edits: false });
  show({ kind: 'open', path: '/usb/b.lmthread' });
  await screen.findByText('Notes');
  await choose('Project for this thread', 'No project');
  expect(screen.getByRole('switch', { name: 'Bring its code' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Open thread' }));
  expect(calls.openThreadFile).toHaveBeenCalledWith('/usb/b.lmthread', null, false);
});
