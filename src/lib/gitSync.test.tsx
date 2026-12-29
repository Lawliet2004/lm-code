import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ action: vi.fn(), offline: vi.fn() }));
vi.mock('./api', () => ({ nativeAvailable: true, api: { workspaceGitAction: mocks.action, getOfflineMode: mocks.offline } }));
import { saveGitPreferences } from './gitPreferences';
import { useAutoSync, useGitSync } from './gitSync';

let token = 'a';
const calls = (name: string) => mocks.action.mock.calls.filter(([, request]) => request.action === name).length;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  token = 'a';
  mocks.offline.mockReset().mockResolvedValue(false);
  mocks.action.mockReset().mockImplementation(async (_root, request) => request.action === 'syncToken' ? { token, branch: 'main' } : { fetched: false });
});
afterEach(() => { vi.useRealTimers(); });

function Panel({ onChange }: { onChange: () => void }) { useGitSync('/repo', onChange); return null; }

it('reports a change once to every panel, with one shared check', async () => {
  const one = vi.fn(), two = vi.fn();
  const view = render(<><Panel onChange={one} /><Panel onChange={two} /></>);
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(one).not.toHaveBeenCalled();
  expect(calls('syncToken')).toBe(2);
  token = 'b';
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(one).toHaveBeenCalledOnce();
  expect(two).toHaveBeenCalledOnce();
  view.unmount();
  const before = calls('syncToken');
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(calls('syncToken')).toBe(before);
});

it('checks remotes in the background only while the preference allows it', async () => {
  const view = render(<Panel onChange={() => {}} />);
  await act(() => vi.advanceTimersByTimeAsync(3 * 60_000 + 4000));
  expect(calls('autoFetch')).toBe(2);
  view.unmount();
  mocks.action.mockClear();
  saveGitPreferences({ diffLayout: 'unified', stashIncludeUntracked: true, autoFetch: false });
  render(<Panel onChange={() => {}} />);
  await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
  expect(calls('autoFetch')).toBe(0);
});

it('keeps watching after a failed check', async () => {
  const change = vi.fn();
  render(<Panel onChange={change} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  mocks.action.mockRejectedValueOnce(new Error('busy'));
  await act(() => vi.advanceTimersByTimeAsync(3100));
  token = 'b';
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(change).toHaveBeenCalledOnce();
});

it('syncs GitHub on a timer and stops in offline mode', async () => {
  const run = vi.fn().mockResolvedValue(undefined);
  function List() { useAutoSync(run, 1000); return null; }
  render(<List />);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(run).toHaveBeenCalledOnce();
  mocks.offline.mockResolvedValue(true);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(run).toHaveBeenCalledOnce();
});

it('does not fetch after the last panel closes during a status check', async () => {
  const view = render(<Panel onChange={vi.fn()} />);
  view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(calls('syncToken')).toBe(1);
  expect(calls('autoFetch')).toBe(0);
});

it('drops pending GitHub refreshes when the view closes during the offline check', async () => {
  const run = vi.fn();
  function List() { useAutoSync(run, 1000); return null; }
  const view = render(<List />);
  act(() => vi.advanceTimersByTime(1000));
  view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(mocks.offline).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});
