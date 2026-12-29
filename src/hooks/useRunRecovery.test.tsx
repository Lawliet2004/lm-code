import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useRunRecovery } from './useRunRecovery';

const mock = vi.hoisted(() => ({ list: vi.fn(async () => []), subscribe: vi.fn(), stop: vi.fn() }));
vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  api: { listActiveRuns: mock.list, onRunsChanged: mock.subscribe },
}));

it('uses two idle fallbacks per minute and wakes immediately on registration and focus', async () => {
  vi.useFakeTimers();
  try {
    mock.subscribe.mockResolvedValue(mock.stop);
    const { unmount } = renderHook(() =>
      useRunRecovery(
        {} as Parameters<typeof useRunRecovery>[0],
        { current: new Map() },
        { current: null },
        vi.fn(),
        vi.fn(),
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(mock.list).toHaveBeenCalledTimes(3);
    await act(async () => {
      mock.subscribe.mock.calls[0][0]();
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(mock.list).toHaveBeenCalledTimes(5);
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(mock.stop).toHaveBeenCalledOnce();
    expect(mock.list).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
  }
});
