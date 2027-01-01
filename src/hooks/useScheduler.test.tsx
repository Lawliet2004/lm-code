import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ scheduledTasks: vi.fn(), onScheduler: vi.fn() }));
vi.mock('../lib/api', () => ({ api, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { OLD_TASKS_KEY } from '../lib/scheduledTasks';
import { useScheduler } from './useScheduler';

const state = (name: string) => ({ tasks: [{ id: 'a', name }], runs: [] });
let refresh: () => void;
beforeEach(() => {
  localStorage.clear();
  api.scheduledTasks.mockReset().mockResolvedValue(state('one'));
  api.onScheduler.mockReset().mockImplementation(async (read: () => void) => { refresh = read; return () => {}; });
});

it('moves the list of an earlier version once, and only forgets it when it arrived', async () => {
  const old = [{ id: 'st_1', name: 'Old', enabled: true }];
  localStorage.setItem(OLD_TASKS_KEY, JSON.stringify(old));
  api.scheduledTasks.mockImplementation(async (action: string) => { if (action === 'import') throw new Error('The database is locked.'); return state('one'); });
  const first = renderHook(() => useScheduler(true));
  await waitFor(() => expect(first.result.current.error).toBe('The database is locked.'));
  expect(localStorage.getItem(OLD_TASKS_KEY)).not.toBeNull();
  first.unmount();
  api.scheduledTasks.mockResolvedValue(state('one')).mockImplementation(async () => state('one'));
  const second = renderHook(() => useScheduler(true));
  await waitFor(() => expect(second.result.current.ready).toBe(true));
  expect(api.scheduledTasks).toHaveBeenCalledWith('import', undefined, old);
  expect(localStorage.getItem(OLD_TASKS_KEY)).toBeNull();
});

it('keeps the newest answer and reports what failed to the one who asked', async () => {
  const { result } = renderHook(() => useScheduler(true));
  await waitFor(() => expect(result.current.tasks[0].name).toBe('one'));
  let late!: (value: unknown) => void;
  api.scheduledTasks.mockImplementationOnce(() => new Promise(resolve => { late = resolve; })).mockResolvedValueOnce(state('saved'));
  act(() => refresh());
  await act(() => result.current.change('save', 'a'));
  await act(async () => late(state('old')));
  expect(result.current.tasks[0].name).toBe('saved');
  api.scheduledTasks.mockRejectedValueOnce(new Error('Choose a model.'));
  await expect(act(() => result.current.change('enable', 'a'))).rejects.toThrow('Choose a model.');
  expect(result.current.tasks[0].name).toBe('saved');
});

it('asks nothing in the browser', () => {
  const { result } = renderHook(() => useScheduler(false));
  expect(result.current.ready).toBe(false);
  expect(api.onScheduler).not.toHaveBeenCalled();
});
