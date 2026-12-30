import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ prepareAgent: vi.fn() }));
vi.mock('../lib/api', () => ({ api: mocks, nativeAvailable: true }));
import { useAgentPreparation } from './useAgentPreparation';

const chosen = { harness: 'antigravity', model: 'fast' };
type Props = Parameters<typeof useAgentPreparation>[0];
const start = (props: Partial<Props> = {}) => renderHook((next: Partial<Props>) => useAgentPreparation({ enabled: true, generating: false, conversationId: 'one', projectId: 'p', agent: () => chosen, ...props, ...next }), { initialProps: {} });
beforeEach(() => { vi.useFakeTimers(); mocks.prepareAgent.mockReset().mockResolvedValue(undefined); });
afterEach(() => { vi.useRealTimers(); });

it('starts the agent once while a message is typed, and says again that it is coming', () => {
  const { result } = start();
  for (let key = 0; key < 30; key++) { act(() => result.current()); vi.advanceTimersByTime(200); }
  expect(mocks.prepareAgent.mock.calls).toEqual([['one', null, chosen]]);
  vi.advanceTimersByTime(45_000);
  act(() => result.current());
  expect(mocks.prepareAgent).toHaveBeenCalledTimes(2);
});

it('names the project of a thread that does not exist yet', () => {
  const { result } = start({ conversationId: null });
  act(() => result.current());
  expect(mocks.prepareAgent).toHaveBeenCalledWith(null, 'p', chosen);
});

it('starts it again for another thread, and after a turn used it', () => {
  const { result, rerender } = start();
  act(() => result.current());
  rerender({ conversationId: 'two' });
  act(() => result.current());
  expect(mocks.prepareAgent).toHaveBeenLastCalledWith('two', null, chosen);
  rerender({ conversationId: 'two', generating: true });
  act(() => result.current());
  expect(mocks.prepareAgent).toHaveBeenCalledTimes(2);
  rerender({ conversationId: 'two', generating: false });
  act(() => result.current());
  expect(mocks.prepareAgent).toHaveBeenCalledTimes(3);
});

it('does nothing without an agent, and keeps a failure to itself', async () => {
  const off = start({ enabled: false });
  act(() => off.result.current());
  expect(mocks.prepareAgent).not.toHaveBeenCalled();
  mocks.prepareAgent.mockRejectedValue(new Error('not signed in'));
  const on = start();
  await act(async () => on.result.current());
});
