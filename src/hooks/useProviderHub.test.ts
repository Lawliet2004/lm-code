import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import type { ProviderHubSnapshot, ProviderInstanceStatus } from '../lib/types';
import { useProviderHub } from './useProviderHub';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: String,
  api: { getProviderHubSnapshot: vi.fn(), probeProviderInstance: vi.fn() },
}));

const discover = vi.mocked(api.getProviderHubSnapshot);
const probe = vi.mocked(api.probeProviderInstance);
const connected: ProviderInstanceStatus = {
  instanceId: 'work', driver: 'codex', installed: true, enabled: true, connected: true,
  displayName: 'Work', isDefault: true, resolvedPath: null, version: null, protocol: 'rpc',
  safetyNote: '', supportedModes: [], checkedAt: 1, error: null,
  auth: { status: 'authenticated', email: null, planLabel: null, method: null, hint: '' },
  models: [{ id: 'test', name: 'Test', description: '', isDefault: true, isCustom: false,
    hidden: false, supportedEfforts: [], defaultEffort: null }],
};
const timeout = {
  ...connected, connected: false, auth: { ...connected.auth, status: 'error' },
  models: [], error: 'ChatGPT account check timed out.',
};

function directory(...statuses: ProviderInstanceStatus[]): ProviderHubSnapshot {
  return {
    config: {
      defaultInstanceId: 'work', projectOverrides: {}, favorites: [],
      instances: statuses.map(s => ({
        id: s.instanceId, driver: s.driver, enabled: s.enabled, displayName: s.displayName,
        binaryPath: '', homePath: '', shadowHomePath: '', launchArgs: [], env: [], model: '',
        reasoningEffort: '', approvalMode: 'default', customModels: [], hiddenModels: [],
      })),
    },
    drivers: [], statuses, checkedAt: Date.now(),
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('keeps a working account during a slow focus check and probes only that account again', async () => {
  discover.mockResolvedValueOnce(directory(connected)).mockImplementationOnce(async update => {
    update?.(timeout);
    return directory(timeout, { ...connected, instanceId: 'other' });
  });
  let recover!: (status: ProviderInstanceStatus) => void;
  probe.mockReturnValueOnce(new Promise(resolve => { recover = resolve; }));
  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  await act(async () => {
    vi.advanceTimersByTime(31_000);
    window.dispatchEvent(new Event('focus'));
  });
  expect(discover).toHaveBeenCalledTimes(1);
  await act(async () => {
    vi.advanceTimersByTime(1_800_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  expect(probe).toHaveBeenCalledExactlyOnceWith('work');
  expect(result.current.snapshot?.statuses[0].connected).toBe(true);
  await act(async () => recover(connected));
  expect(result.current.snapshot?.statuses.map(s => s.connected)).toEqual([true, true]);
  expect(result.current.loading).toBe(false);
});

it('recovers automatically after a second timeout without touching signed-out or disabled profiles', async () => {
  discover.mockResolvedValue(directory(timeout,
    { ...timeout, instanceId: 'off', enabled: false },
    { ...timeout, instanceId: 'out', auth: { ...connected.auth, status: 'unauthenticated' } }));
  probe.mockResolvedValueOnce(timeout).mockResolvedValueOnce(connected);
  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  expect(probe).toHaveBeenCalledExactlyOnceWith('work');
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(result.current.snapshot?.statuses[0].connected).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(120000));
  expect(probe).toHaveBeenCalledTimes(2);
});

it('ignores a recovery that completes after the account was removed', async () => {
  discover.mockResolvedValue(directory(timeout));
  let finish!: (status: ProviderInstanceStatus) => void;
  probe.mockResolvedValueOnce(timeout).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  act(() => result.current.setSnapshot(directory()));
  await act(async () => finish(connected));
  expect(result.current.snapshot?.statuses).toEqual([]);
});

it('stops background discovery after bounded retries and resumes on return', async () => {
  discover.mockRejectedValue(new Error('Connection reset'));
  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  for (const delay of [5000, 20000, 60000, 120000]) {
    await act(async () => vi.advanceTimersByTimeAsync(delay));
  }
  expect(discover).toHaveBeenCalledTimes(4);
  discover.mockResolvedValue(directory(connected));
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(result.current.error).toBe('');
  expect(result.current.snapshot?.statuses[0].connected).toBe(true);
});

it('queues follow-up refresh instead of overlapping an in-flight snapshot check', async () => {
  let resolveFirst!: (snap: ProviderHubSnapshot) => void;
  let resolveSecond!: (snap: ProviderHubSnapshot) => void;
  discover
    .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve; }));

  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  expect(discover).toHaveBeenCalledTimes(1);

  act(() => result.current.setSnapshot(directory()));
  await act(async () => {});
  expect(discover).toHaveBeenCalledTimes(1);

  await act(async () => resolveFirst(directory(connected)));
  expect(discover).toHaveBeenCalledTimes(2);
  expect(result.current.loading).toBe(true);

  await act(async () => resolveSecond(directory(connected)));
  expect(result.current.loading).toBe(false);
  expect(result.current.snapshot?.statuses[0].connected).toBe(true);
});

it('keeps a working account connected when every recheck times out, until a confirmed sign-out', async () => {
  const signedOut = { ...timeout, error: null, auth: { ...connected.auth, status: 'unauthenticated' } };
  discover.mockResolvedValueOnce(directory(connected)).mockResolvedValueOnce(directory(timeout))
    .mockResolvedValueOnce(directory(signedOut));
  probe.mockResolvedValue(timeout);
  const { result } = renderHook(() => useProviderHub());
  await act(async () => {});
  await act(async () => { await result.current.refresh(); });
  for (const delay of [5000, 20000, 60000, 120000]) {
    await act(async () => vi.advanceTimersByTimeAsync(delay));
  }
  expect(result.current.snapshot?.statuses[0]).toMatchObject({ connected: true, models: connected.models });
  expect(probe).toHaveBeenCalledTimes(4);
  await act(async () => { await result.current.refresh(); });
  expect(result.current.snapshot?.statuses[0].connected).toBe(false);
});

it('defers startup discovery without delaying manual refresh or launching duplicate probes', async () => {
  discover.mockResolvedValue(directory(connected));
  const { result, unmount } = renderHook(() => useProviderHub(true, true));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(discover).not.toHaveBeenCalled();
  expect(result.current.loading).toBe(true);
  await act(async () => { await result.current.refresh(); });
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(discover).toHaveBeenCalledTimes(1);
  unmount();
  renderHook(() => useProviderHub(true, true));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(discover).toHaveBeenCalledTimes(2);
});
