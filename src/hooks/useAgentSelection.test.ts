import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAgentSelection } from './useAgentSelection';

const api = vi.hoisted(() => ({ getConversationHarness: vi.fn(), setConversationHarness: vi.fn() }));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: String }));
const config = { defaultHarness: 'codex', connectors: {}, favorites: [] };
const error = vi.fn();
beforeEach(() => vi.resetAllMocks());

it('keeps the draft choice local and pins the actual account default when creating a chat', async () => {
  const { result, rerender } = renderHook(owner => useAgentSelection(null, owner, config, error), { initialProps: 'draft1' });
  expect(result.current.forNewChat('pro-only')).toMatchObject({ harness: 'codex', model: 'pro-only' });
  await act(async () => { await result.current.select({ harness: 'codex-work', model: 'work-only' }); });
  expect(result.current.forNewChat()).toMatchObject({ harness: 'codex-work', model: 'work-only' });
  expect(api.setConversationHarness).not.toHaveBeenCalled();
  rerender('draft2');
  expect(result.current.harness).toBe('codex');
  expect(result.current.model).toBeNull();
});

it('ignores a late account read after switching conversations', async () => {
  let resolveFirst!: (value: unknown) => void;
  api.getConversationHarness
    .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ overrideHarness: 'codex-work', effectiveModel: 'work-only' });
  const { result, rerender } = renderHook(id => useAgentSelection(id, id, config, error), { initialProps: 'first' });
  rerender('second');
  await waitFor(() => expect(result.current.harness).toBe('codex-work'));
  await act(async () => resolveFirst({ overrideHarness: 'antigravity', effectiveModel: 'other' }));
  expect(result.current.model).toBe('work-only');
  await result.current.pin('second', 'work-only');
  expect(api.setConversationHarness).not.toHaveBeenCalled();
});

it('requires explicit selection after a failed read and allows recovery', async () => {
  api.getConversationHarness.mockRejectedValueOnce(new Error('read failed'));
  api.setConversationHarness.mockResolvedValueOnce({ effectiveHarness: 'codex-work', effectiveModel: 'work-only' });
  const { result } = renderHook(() => useAgentSelection('chat', 'chat', config, error));
  await waitFor(() => expect(result.current.readFailed).toBe(true));
  expect(result.current.pending).toBe(false);
  await act(async () => { await result.current.select({ harness: 'codex-work', model: 'work-only' }); });
  expect(result.current.readFailed).toBe(false);
  expect(result.current.harness).toBe('codex-work');
});
