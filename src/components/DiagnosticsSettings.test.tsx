import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { AppProcess, Bootstrap } from '../lib/types';

const mocks = vi.hoisted(() => ({
  appResources: vi.fn(), runtimeDiagnostics: vi.fn(), stopAppProcess: vi.fn(async () => {}), failedResponses: vi.fn(), appLog: vi.fn(), saveDiagnosticReport: vi.fn(async () => {}), openAppFolder: vi.fn(),
  save: vi.fn(), checkForUpdates: vi.fn(), updates: vi.fn(), aboutApp: vi.fn(), openUrl: vi.fn(async () => {}),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: mocks }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }));

import { AboutSettings } from './AboutSettings';
import { DiagnosticsSettings, processRows, readLog } from './DiagnosticsSettings';
import { HistoryChart, niceCeiling } from './HistoryChart';

const process = (patch: Partial<AppProcess>): AppProcess => ({ pid: 1, parent: 0, level: 0, name: 'x', command: 'x --y', cpu: 1, memory: 1024, started: 100, kind: 'child', ...patch });
const processes = [
  process({ pid: 10, name: 'lm-code', kind: 'app' }), process({ pid: 11, level: 1, name: 'WebKitWebProcess', kind: 'view', cpu: 4, memory: 2048 }),
  process({ pid: 12, level: 1, name: 'node', command: 'node server.js' }), process({ pid: 13, level: 1, name: 'WebKitNetworkProcess', kind: 'view', cpu: 2 }),
];
const data = { conversations: [{ id: 't1', title: 'Fix the cart', updatedAt: 1 }], providers: [{ id: 'p', apiFormat: 'openai-chat-completions', verified: true }] } as unknown as Bootstrap;
const hub = { snapshot: { statuses: [{ instanceId: 'a', driver: 'codex', displayName: 'ChatGPT', enabled: true, installed: true, connected: false, error: 'Sign in again.' }] } } as unknown as ProviderHub;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockClear();
  mocks.appResources.mockResolvedValue({ processes, history: [{ at: 0, cpu: 4, memory: 1e6, processes: 4 }, { at: 60_000, cpu: 8, memory: 3e8, processes: 4 }], cores: 4, totalMemory: 1e10 });
  mocks.runtimeDiagnostics.mockResolvedValue({ firstTokenMs: 1250, failedTools: 3, databaseBytes: 5e6, reusableBytes: 0 });
  mocks.failedResponses.mockResolvedValue([{ conversation: 't1', title: 'Fix the cart', model: 'm', error: 'No connection', at: Date.now() }]);
  mocks.appLog.mockResolvedValue({ folder: '/logs', text: '2026-12-31 10:00:00.000 INFO  Started\n2026-12-31 10:01:00.000 ERROR Could not read\n    line two\n' });
});

it('shows what runs, ends a process only after asking, and opens a failed thread', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  render(<DiagnosticsSettings data={data} providerHub={hub} onOpenRun={open} onNavigate={vi.fn()} />);
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(4);
  expect(within(table).getByText('Window contents')).toBeInTheDocument();
  expect(within(table).getAllByRole('button')).toHaveLength(1);
  await user.click(within(table).getByRole('button', { name: 'Stop' }));
  expect(mocks.stopAppProcess).not.toHaveBeenCalled();
  await user.click(within(table).getByRole('button', { name: 'Stop it' }));
  expect(mocks.stopAppProcess).toHaveBeenLastCalledWith(12, 100, false);
  await user.click(within(table).getByRole('button', { name: 'Stop' }));
  await user.click(within(table).getByRole('button', { name: 'End it now' }));
  expect(mocks.stopAppProcess).toHaveBeenLastCalledWith(12, 100, true);
  expect(screen.getByText('Sign in again.')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: /Fix the cart/ }));
  expect(open).toHaveBeenCalledWith('t1');
});

it('finds entries in the log and saves a report without names of threads', async () => {
  const user = userEvent.setup();
  mocks.save.mockResolvedValue('/home/ada/report.md');
  render(<DiagnosticsSettings data={data} providerHub={hub} onNavigate={vi.fn()} />);
  expect(await screen.findByText(/Could not read/)).toHaveTextContent('Could not read line two');
  await user.click(screen.getByRole('radio', { name: 'Problems' }));
  expect(screen.queryByText('Started')).toBeNull();
  await user.type(screen.getByRole('searchbox', { name: 'Find in the log' }), 'nothing like it');
  expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save report…' }));
  await user.click(screen.getByRole('checkbox', { name: 'The end of the log' }));
  await user.click(screen.getByRole('button', { name: 'Save…' }));
  await waitFor(() => expect(mocks.saveDiagnosticReport).toHaveBeenCalled());
  const [path, parts] = mocks.saveDiagnosticReport.mock.calls[0] as unknown as [string, { log: boolean; failures: boolean; notes: string[] }];
  expect([path, parts.log, parts.failures]).toEqual(['/home/ada/report.md', false, true]);
  expect(JSON.stringify(parts.notes)).not.toContain('Fix the cart');
});

it('reads a value of the history with the keyboard and scales to round numbers', () => {
  expect([0, 3, 12, 41, 260].map(niceCeiling)).toEqual([1, 5, 20, 50, 500]);
  render(<HistoryChart label="Memory" points={[{ at: 0, value: 1 }, { at: 1000, value: 3 }]} format={value => `${value} MB`} ceiling={niceCeiling} />);
  const plot = screen.getByRole('img', { name: 'Memory over time. Now 3 MB, highest 3 MB.' });
  fireEvent.keyDown(plot, { key: 'ArrowLeft' });
  expect(screen.getByRole('status')).toHaveTextContent('1 MB');
});

it('joins the web view and keeps the lines of one entry together', () => {
  expect(processRows(processes).map(row => [row.title, row.cpu])).toEqual([['LM Code', 1], ['Window contents', 6], ['node', 1]]);
  expect(readLog('half a line\n2026-01-01 00:00:00.001 ERROR a\n    b\n2026-01-01 00:00:01.001 INFO  c\n')).toEqual([
    { at: '2026-01-01 00:00:01', level: 'INFO', text: 'c' }, { at: '2026-01-01 00:00:00', level: 'ERROR', text: 'a\nb' }]);
});

it('tells about a new version only when there is one, and lets you skip it', async () => {
  const user = userEvent.setup();
  const base = { current: '0.1.2', automatic: false, checkedAt: 0, skipped: false, update: null };
  mocks.aboutApp.mockResolvedValue({ version: '0.1.2', commit: 'abc1234', built: '2026-12-31', debug: false, system: 'Ubuntu · x86_64', webView: '2.50', dataFolder: '/home/ada/.local/share/app' });
  mocks.updates.mockImplementation(async (change?: { automatic?: boolean; skip?: string }) => change?.skip
    ? { ...base, checkedAt: Date.now(), skipped: true, update } : { ...base, automatic: Boolean(change?.automatic) });
  const update = { version: '0.2.0', name: 'LM Code 0.2', notes: '## New things', page: 'https://github.com/Lawliet2004/lm-code/releases/tag/v0.2.0', published: '2027-01-01T00:00:00Z', fits: true };
  mocks.checkForUpdates.mockResolvedValueOnce({ ...base, checkedAt: Date.now() }).mockResolvedValue({ ...base, checkedAt: Date.now(), update });
  render(<AboutSettings />);
  expect(await screen.findByText(/Version 0.1.2/)).toBeInTheDocument();
  await user.click(await screen.findByRole('switch', { name: 'Check once a day' }));
  await waitFor(() => expect(mocks.updates).toHaveBeenLastCalledWith({ automatic: true }));
  await user.click(screen.getByRole('button', { name: 'Check for updates' }));
  expect(await screen.findByText(/This is the newest version/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check for updates' }));
  expect(await screen.findByText('Version 0.2.0 is out')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /Download page/ }));
  expect(mocks.openUrl).toHaveBeenCalledWith(update.page);
  await user.click(screen.getByRole('button', { name: 'Skip' }));
  expect(await screen.findByText('Skipped')).toBeInTheDocument();
});
