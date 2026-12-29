import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useScheduler } from './useScheduler';
const mock = vi.hoisted(() => ({ command: vi.fn(), subscribe: vi.fn() }));
vi.mock('../lib/api', () => ({ api: { scheduledTasks: mock.command, onScheduler: mock.subscribe } }));

it('never activates old definitions on startup and tracks remote runs', async () => {
  mock.subscribe.mockResolvedValue(vi.fn());
  mock.command.mockResolvedValue({ jobs: {}, runs: [] });
  const { result } = renderHook(() => useScheduler(true));
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(mock.command).toHaveBeenCalledExactlyOnceWith('list');
  const run = { id: '1', taskId: 'x', status: 'running', at: 100 };
  mock.command.mockResolvedValue({ jobs: { x: { next: null, endpoint: null } }, runs: [run] });
  await act(async () => mock.subscribe.mock.calls[0][0]());
  expect(result.current.runs[0]).toEqual(run);
  mock.command.mockRejectedValueOnce(new Error('Failed to cancel'));
  await act(() => result.current.change('cancel', '1'));
  expect(result.current.error).toContain('Failed to cancel');
  expect(result.current.runs[0].status).toBe('running');
});
