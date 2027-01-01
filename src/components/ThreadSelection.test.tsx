import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearNotices, NOTICE_MS } from '../lib/threadMoves';
import { updateAppSettings } from '../lib/appSettings';
import type { ThreadPlace, ThreadStep, WorkspaceIndex } from '../lib/types';
import { Sidebar } from './Sidebar';
import { ThreadUndo } from './ThreadUndo';

const calls = vi.hoisted(() => ({ moveThreads: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: calls.confirm, open: vi.fn(), message: vi.fn() }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: {
  moveThreads: calls.moveThreads, projectBranches: async () => ({}), threadAgents: async () => ({ host: null, agents: {} }), workspaceIndex: async () => ({ projects: [], tasks: {} }),
} }));

const names = ['One', 'Two', 'Three', 'Four'];
const threads = names.map((title, index) => ({ id: title.toLowerCase(), title, updatedAt: 10_000 - index, providerId: null, modelId: null, providerSelectionRequired: false }));
const place: ThreadPlace = { archived: false, pinned: false, trashedAt: null, settledAt: null, activeAt: null, snoozedAt: null, snoozedUntil: null };
let server: WorkspaceIndex;
const onSelect = vi.fn();
const onRead = vi.fn();

function App() {
  const [workspace, setWorkspace] = useState(server);
  return <>
    <Sidebar page="chat" onPage={vi.fn()} conversations={threads} activeId="one" onSelect={onSelect} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()} theme="dark" onTheme={vi.fn()}
      workspace={workspace} onWorkspace={setWorkspace} onMarkAllRead={onRead}
      sessionRuns={{ two: { unread: true, generating: false, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false, followUps: [], queuePaused: false } }}
      footer={<ThreadUndo onIndex={setWorkspace} onOpen={onSelect} onError={vi.fn()} />} />
    <textarea aria-label="Message" />
  </>;
}
const row = (name: string) => screen.getByRole('button', { name });
const listed = () => [...document.querySelectorAll('.codex-project-list .codex-chat-btn')].map(button => button.getAttribute('aria-label'));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearNotices();
  localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } }));
  server = { projects: [], tasks: Object.fromEntries(threads.map(thread => [thread.id, { projectId: null, archived: false, pinned: false }])) };
  calls.moveThreads.mockImplementation(async (ids: string[], step: ThreadStep) => {
    const before: Record<string, ThreadPlace> = {};
    const tasks = { ...server.tasks };
    for (const id of ids) {
      const { projectId: _project, ...rest } = tasks[id];
      before[id] = { ...place, ...rest };
      tasks[id] = { ...tasks[id], ...(step.kind === 'back' ? step.places[id] : step.kind === 'archive' ? { archived: true } : step.kind === 'settle' ? { settledAt: Date.now() } : {}) };
    }
    server = { ...server, tasks };
    return { index: server, before, busy: [] };
  });
});
afterEach(() => vi.useRealTimers());

it('picks threads with Ctrl and Shift, and a plain click then picks too', async () => {
  render(<App />);
  fireEvent.click(row('Two'), { ctrlKey: true });
  expect(onSelect).not.toHaveBeenCalled();
  expect(row('Two')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(row('Four'), { shiftKey: true });
  const bar = await screen.findByRole('toolbar', { name: 'Selected threads' });
  expect(within(bar).getByText('3 selected')).toBeVisible();
  fireEvent.click(row('Three'));
  expect(within(bar).getByText('2 selected')).toBeVisible();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('toolbar', { name: 'Selected threads' })).toBeNull();
  fireEvent.click(row('Three'));
  expect(onSelect).toHaveBeenCalledWith('three');
});

it('archives what was picked with one call, and one key brings all of it back', async () => {
  const user = userEvent.setup();
  render(<App />);
  fireEvent.click(row('Two'), { ctrlKey: true });
  fireEvent.click(row('Three'), { shiftKey: true });
  await user.click(await screen.findByRole('button', { name: 'Archive the selected threads' }));
  expect(calls.moveThreads.mock.calls).toEqual([[['two', 'three'], { kind: 'archive' }]]);
  expect(await screen.findByText('Archived 2 threads')).toBeVisible();
  await waitFor(() => expect(listed()).toEqual(['One', 'Four']));
  expect(screen.queryByRole('toolbar', { name: 'Selected threads' })).toBeNull();
  await user.keyboard('{Control>}z{/Control}');
  await waitFor(() => expect(listed()).toEqual(names));
  expect(screen.queryByText('Archived 2 threads')).toBeNull();
});

it('leaves the key to the message box once something was typed', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'Options for Four' }));
  await user.click(screen.getByRole('menuitem', { name: 'Archive Four' }));
  expect(await screen.findByText('Archived “Four”')).toBeVisible();
  const box = screen.getByRole('textbox', { name: 'Message' });
  await user.type(box, 'hello');
  await user.keyboard('{Control>}z{/Control}');
  expect(calls.moveThreads).toHaveBeenCalledTimes(1);
  // The button does it wherever the keyboard is.
  await user.click(screen.getByRole('button', { name: /Undo/ }));
  await waitFor(() => expect(listed()).toEqual(names));
});

it('hides the notice after a while, but not while it is pointed at', async () => {
  vi.useFakeTimers();
  render(<App />);
  fireEvent.click(row('Two'), { ctrlKey: true });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settle the selected threads' })); });
  const notice = screen.getByText('Settled “Two”').closest<HTMLElement>('.thread-undo')!;
  fireEvent.pointerEnter(notice);
  await act(async () => { await vi.advanceTimersByTimeAsync(NOTICE_MS * 2); });
  expect(notice).toBeInTheDocument();
  fireEvent.pointerLeave(notice);
  await act(async () => { await vi.advanceTimersByTimeAsync(NOTICE_MS + 100); });
  expect(notice).not.toBeInTheDocument();
});

it('has a menu for the picked threads: groups, read marks and everything shown', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole('button', { name: 'Options for Two' }));
  await user.click(screen.getByRole('menuitem', { name: 'Select Two and others' }));
  await user.click(screen.getByRole('button', { name: 'More for the selected threads' }));
  await user.click(screen.getByRole('menuitem', { name: 'Select all shown' }));
  expect(screen.getByText('4 selected')).toBeVisible();
  fireEvent.contextMenu(row('Two'));
  await user.click(screen.getByRole('menuitem', { name: 'Mark as read' }));
  expect(onRead).toHaveBeenCalledWith(['one', 'two', 'three', 'four']);
  fireEvent.click(row('Two'), { ctrlKey: true });
  fireEvent.click(row('Four'), { ctrlKey: true });
  await user.click(screen.getByRole('button', { name: 'More for the selected threads' }));
  await user.click(screen.getByRole('menuitem', { name: 'Thread group…' }));
  await user.type(screen.getByLabelText('Thread group name'), 'Release{Enter}');
  expect(JSON.parse(localStorage.getItem('lmcode.threadGroups.v1')!)).toEqual({ two: 'Release', four: 'Release' });
});

it('leaves threads that wait for the person where they are, and says so', async () => {
  render(<App />);
  fireEvent.click(row('Two'), { ctrlKey: true });
  fireEvent.click(row('Three'), { ctrlKey: true });
  await userEvent.click(screen.getByRole('button', { name: 'Snooze the selected threads' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Indefinitely' }));
  // Two has an answer nobody has read yet.
  expect(calls.moveThreads).toHaveBeenCalledWith(['three'], { kind: 'snooze', until: null });
  expect(await screen.findByText('Snoozed “Three”. 1 thread waiting for you stayed.')).toBeVisible();
});

it('asks once for all of them when Settings say so', async () => {
  updateAppSettings({ askArchive: true });
  calls.confirm.mockResolvedValueOnce(false);
  render(<App />);
  fireEvent.click(row('Two'), { ctrlKey: true });
  fireEvent.click(row('Three'), { ctrlKey: true });
  await userEvent.click(screen.getByRole('button', { name: 'Archive the selected threads' }));
  expect(calls.confirm).toHaveBeenCalledTimes(1);
  expect(calls.moveThreads).not.toHaveBeenCalled();
});
