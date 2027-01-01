import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { choose } from '../test/choose';
import { beforeEach, expect, it, vi } from 'vitest';
import { BranchCompare } from './BranchCompare';
import { GitHubAccount } from './GitHubAccount';
import { ImportActions } from './ImportActions';
import { PrivateValues } from './PrivateValues';
import { TurnReview } from './TurnReview';
import { useSubagentApprovals } from '../hooks/useSubagentApprovals';
import { useAutoSync } from '../lib/gitSync';

const mocks = vi.hoisted(() => ({
  action: vi.fn(), tree: vi.fn(), values: vi.fn(), inspect: vi.fn(), pending: vi.fn(), changed: vi.fn(), offline: vi.fn(),
}));
vi.mock('../lib/api', () => ({
  api: {
    workspaceGitAction: mocks.action, turnTreeChanges: mocks.tree, privateValues: mocks.values, workspaceInspect: mocks.inspect,
    pendingSubagentApprovals: mocks.pending, onRunsChanged: mocks.changed, getOfflineMode: mocks.offline,
  },
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const patch = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
beforeEach(() => { vi.resetAllMocks(); });

it('opens the checkout comparison when a turn has no recorded edit', async () => {
  mocks.tree.mockResolvedValue({ status: 'open', diff: patch('made-by-shell.txt'), truncated: false, overlap: true });
  render(<TurnReview turn={{ conversationId: 'c', turnId: 'm', files: [] }} onLive={() => {}} />);
  expect((await screen.findAllByText(/made-by-shell.txt/))[0]).toBeVisible();
  expect(mocks.tree).toHaveBeenCalledWith('c', 'm');
  expect(screen.getByText(/never recorded its end/)).toBeVisible();
  expect(screen.getByText(/Another thread worked in this checkout/)).toBeVisible();
});

it('never shows workspace changes in place of a missing record', async () => {
  mocks.tree.mockResolvedValue({ status: 'unavailable', diff: '', truncated: false, overlap: false });
  render(<TurnReview turn={{ conversationId: 'c', turnId: 'm', files: [] }} onLive={() => {}} />);
  expect(await screen.findByText(/No checkout comparison is available/)).toBeVisible();
  expect(mocks.action).not.toHaveBeenCalled();
});

it('compares the branch with a chosen base', async () => {
  mocks.action.mockImplementation(async (_root: string, request: { base?: string }) => ({
    base: request.base ?? 'main', bases: ['main', 'release'], commits: 2, diff: patch('a.ts') }));
  render(<BranchCompare root="/r" revision="1" />);
  expect(await screen.findByText('2 commits · 1 file')).toBeVisible();
  fireEvent.click(screen.getByRole('combobox', { name: 'Compare with' }));
  fireEvent.click(screen.getByRole('option', { name: 'release' }));
  await waitFor(() => expect(mocks.action).toHaveBeenLastCalledWith('/r', { action: 'branchCompare', base: 'release' }));
});

it('saves the GitHub account for this folder only', async () => {
  const accounts = [{ host: 'github.com', login: 'work', active: true }, { host: 'github.com', login: 'home', active: false }];
  mocks.action.mockResolvedValue({ accounts, chosen: null });
  const changed = vi.fn();
  render(<GitHubAccount root="/r" onChanged={changed} />);
  await screen.findByRole('combobox', { name: 'GitHub account' });
  choose('GitHub account', 'home');
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(mocks.action).toHaveBeenCalledWith('/r', { action: 'ghChooseAccount', account: { host: 'github.com', login: 'home' } });
});

it('passes a private value to the backend and only its name to the draft', async () => {
  mocks.values.mockResolvedValue([]);
  const use = vi.fn();
  const { container } = render(<PrivateValues conversationId="c" onUse={use} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'api_token' } });
  const field = screen.getByLabelText('Value') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'synthetic-secret' } });
  fireEvent.submit(container.querySelector('form')!);
  await waitFor(() => expect(use).toHaveBeenCalledWith('API_TOKEN'));
  expect(mocks.values).toHaveBeenLastCalledWith('c', 'API_TOKEN', 'synthetic-secret');
  expect(field.value).toBe('');
  expect(JSON.stringify({ ...localStorage })).not.toContain('synthetic-secret');
});

it('previews repository commands and imports only the chosen ones', async () => {
  const files: Record<string, unknown> = {
    'lmcode.json': { actions: [{ name: 'Dev', command: 'make dev' }, { name: 'Hidden', command: 'ls\nrm -rf x' }] },
    'package.json': { scripts: { test: 'vitest', 'bad; name': 'x' } },
  };
  mocks.inspect.mockImplementation(async (path: string, directory: boolean) => directory
    ? { entries: [...Object.keys(files), 'yarn.lock'].map(name => ({ name, kind: 'file' })) }
    : { content: JSON.stringify(files[path]) });
  const done = vi.fn();
  render(<ImportActions root="/r" actions={[{ id: '1', name: 'Dev', command: 'old' }]} onImport={done} onClose={() => {}} />);
  expect(await screen.findByText('make dev')).toBeVisible();
  expect(screen.getByText('Replaces: old')).toBeVisible();
  expect(screen.getByText('yarn run test')).toBeVisible();
  expect(screen.queryByText(/Hidden|bad;/)).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /yarn run test/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Import selected' }));
  expect(done).toHaveBeenCalledWith([{ name: 'test', command: 'yarn run test', source: 'package.json' }]);
});

it('announces each background approval once', async () => {
  let changed = () => {};
  mocks.changed.mockImplementation((run: () => void) => { changed = run; return Promise.resolve(() => {}); });
  mocks.pending.mockResolvedValue([{ conversationId: 'c', request: { id: 'a' } }]);
  const announce = vi.fn();
  const { result } = renderHook(() => useSubagentApprovals(announce));
  await waitFor(() => expect(result.current).toHaveLength(1));
  await act(async () => changed());
  expect(announce).toHaveBeenCalledTimes(1);
  mocks.pending.mockResolvedValue([]);
  await act(async () => changed());
  expect(result.current).toEqual([]);
});

it('keeps only background work running while the window is hidden', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  mocks.offline.mockResolvedValue(false);
  const list = vi.fn(async () => {}), watch = vi.fn(async () => {});
  const { unmount } = renderHook(() => { useAutoSync(list, 1000); useAutoSync(watch, 1000, true, true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  expect(list).not.toHaveBeenCalled();
  expect(watch).toHaveBeenCalledTimes(1);
  unmount();
  hidden.mockRestore();
  vi.useRealTimers();
});
