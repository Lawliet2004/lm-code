import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MaintenanceView } from '../lib/types';

const mocks = vi.hoisted(() => ({ maintenance: vi.fn(), runMaintenance: vi.fn(), compactDatabase: vi.fn(), worktreeSettings: vi.fn() }));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: mocks }));

import { lightweightStartup, saveLightweightStartup } from '../lib/startup';
import { MaintenanceSettings } from './MaintenanceSettings';

let view: MaintenanceView;
const page = () => <MaintenanceSettings onResetAppearance={vi.fn()} onNavigate={vi.fn()} onRefreshBootstrap={vi.fn(async () => {})} />;
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  view = { settings: { awake: 'working', screen: false, emptyTrash: null, trashArchived: null, compact: true, continueThreads: false, closeToTray: false }, awake: { holding: true, problem: null }, last: null, databaseBytes: 90_000_000, reusableBytes: 40_000_000 };
  mocks.maintenance.mockImplementation(async (next?: MaintenanceView['settings']) => { if (next) view = { ...view, settings: next }; return view; });
  mocks.worktreeSettings.mockResolvedValue({ settings: { cleanup: { deletedThreads: true, merged: true, unchanged: false, inactiveDays: null, settledDays: 0 } } });
});

it('saves each choice at once and says when the computer is held awake', async () => {
  const user = userEvent.setup();
  render(page());
  expect(await screen.findByText('Awake now')).toBeInTheDocument();
  expect(await screen.findByText('3 rules on')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'Never' }));
  await waitFor(() => expect(view.settings.awake).toBe('never'));
  expect(screen.getByRole('switch', { name: 'Keep the screen on too' })).toBeDisabled();
  await user.click(screen.getByRole('switch', { name: 'Continue threads after a restart' }));
  await user.click(screen.getByRole('switch', { name: 'Empty Trash' }));
  await waitFor(() => expect(view.settings).toMatchObject({ continueThreads: true, emptyTrash: 30 }));
  const days = screen.getByRole('spinbutton', { name: 'Days in Trash' });
  await user.clear(days);
  await user.type(days, '7{Enter}');
  await waitFor(() => expect(view.settings.emptyTrash).toBe(7));
});

it('runs upkeep and compacts on request, and shows why it could not', async () => {
  const user = userEvent.setup();
  mocks.runMaintenance.mockResolvedValue({ at: Date.now(), worktrees: 2, deletedThreads: 1, trashedThreads: 0, bytes: 2_097_152, problems: [] });
  mocks.compactDatabase.mockRejectedValueOnce(new Error('Wait for running responses to finish.')).mockResolvedValue(41_943_040);
  render(page());
  await user.click(await screen.findByRole('button', { name: 'Run now' }));
  expect(await screen.findByText('Done: 2 worktrees removed, 1 thread deleted, 2.0 MB freed.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Compact now' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Wait for running responses');
  await user.click(screen.getByRole('button', { name: 'Compact now' }));
  expect(await screen.findByText('Freed 40.0 MB.')).toBeInTheDocument();
});

it('keeps the light start across launches, apart from reopening files', () => {
  const toggle = () => screen.getByRole('switch', { name: 'Light start' });
  try {
    const first = render(page());
    expect(toggle()).not.toBeChecked();
    fireEvent.click(toggle());
    expect(lightweightStartup()).toBe(true);
    first.unmount();
    render(page());
    expect(toggle()).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Reopen files' })).not.toBeChecked();
  } finally { saveLightweightStartup(false); }
});
