import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAgentSelection } from './useAgentSelection';

const api = vi.hoisted(() => ({ getConversationHarness: vi.fn(), setConversationHarness: vi.fn() }));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: String }));
const config = { defaultHarness: 'codex', connectors: {}, favorites: [] };
const error = vi.fn();
beforeEach(() => vi.resetAllMocks());

it('keeps the selected model across new chats and existing conversations until changed or cleared', async () => {
  api.getConversationHarness.mockResolvedValue({
    defaultHarness: 'codex',
    overrideHarness: 'antigravity',
    effectiveHarness: 'antigravity',
    effectiveModel: 'gemini-4-hydrogen',
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
  });
  api.setConversationHarness.mockResolvedValue({
    effectiveHarness: 'codex-work',
    effectiveModel: 'work-only',
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
  });

  const { result, rerender } = renderHook(
    ({ id, owner }: { id: string | null; owner: string }) => useAgentSelection(id, owner, config, error),
    { initialProps: { id: null as string | null, owner: 'new:0' } },
  );
  expect(result.current.forNewChat('pro-only')).toMatchObject({ harness: 'codex', model: 'pro-only' });

  await act(async () => { await result.current.select({ harness: 'codex-work', model: 'work-only' }); });
  expect(result.current.forNewChat()).toMatchObject({ harness: 'codex-work', model: 'work-only' });
  expect(api.setConversationHarness).not.toHaveBeenCalled();

  // Opening a new chat preserves the currently selected model.
  rerender({ id: null, owner: 'new:1' });
  expect(result.current.harness).toBe('codex-work');
  expect(result.current.model).toBe('work-only');

  // Opening another existing chat still keeps the currently selected model in the UI.
  rerender({ id: 'chat-2', owner: 'chat-2' });
  await waitFor(() => expect(api.getConversationHarness).toHaveBeenCalledWith('chat-2'));
  expect(result.current.harness).toBe('codex-work');
  expect(result.current.model).toBe('work-only');

  // Pinning on send updates the conversation's saved harness in the backend when it differs.
  await act(async () => { await result.current.pin('chat-2', 'work-only'); });
  expect(api.setConversationHarness).toHaveBeenCalledWith('chat-2', 'codex-work', {
    model: 'work-only',
    reasoningEffort: null,
    approvalMode: 'full-auto',
  });

  // Clearing back to the default resets to config.defaultHarness.
  act(() => { result.current.clearDraft(); });
  rerender({ id: null, owner: 'new:2' });
  expect(result.current.harness).toBe('codex');
  expect(result.current.model).toBeNull();
});

it('ignores a late account read after switching conversations and avoids redundant pinning when DB matches', async () => {
  let resolveFirst!: (value: unknown) => void;
  api.getConversationHarness
    .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({
      overrideHarness: 'codex-work',
      effectiveModel: 'work-only',
      effectiveReasoningEffort: null,
      effectiveApprovalMode: 'full-auto',
    });
  const { result, rerender } = renderHook(id => useAgentSelection(id, id, config, error), { initialProps: 'first' });
  await act(async () => {
    api.setConversationHarness.mockResolvedValueOnce({
      effectiveHarness: 'codex-work',
      effectiveModel: 'work-only',
      effectiveReasoningEffort: null,
      effectiveApprovalMode: 'full-auto',
    });
    await result.current.select({ harness: 'codex-work', model: 'work-only' });
  });
  api.setConversationHarness.mockClear();

  rerender('second');
  await waitFor(() => expect(api.getConversationHarness).toHaveBeenCalledWith('second'));
  await waitFor(() => expect(result.current.pending).toBe(false));
  await act(async () => resolveFirst({ overrideHarness: 'antigravity', effectiveModel: 'other' }));
  expect(result.current.harness).toBe('codex-work');
  expect(result.current.model).toBe('work-only');
  await result.current.pin('second', 'work-only');
  expect(api.setConversationHarness).not.toHaveBeenCalled();
});

it('allows sending with the active session model even if reading historical conversation state fails', async () => {
  api.getConversationHarness.mockRejectedValueOnce(new Error('read failed'));
  api.setConversationHarness.mockResolvedValueOnce({
    effectiveHarness: 'codex-work',
    effectiveModel: 'work-only',
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
  });
  const { result } = renderHook(() => useAgentSelection('chat', 'chat', config, error));
  await waitFor(() => expect(result.current.pending).toBe(false));
  expect(result.current.readFailed).toBe(false);
  await act(async () => { await result.current.select({ harness: 'codex-work', model: 'work-only' }); });
  expect(result.current.harness).toBe('codex-work');
  expect(result.current.model).toBe('work-only');
});

it('uses a project default without changing the selected model in other projects', async () => {
  const { result, rerender } = renderHook((scoped: boolean) =>
    useAgentSelection(null, 'new:1', config, error, scoped ? { harness: 'work', model: 'small' } : undefined),
    { initialProps: true });
  expect(result.current.forNewChat()).toMatchObject({ harness: 'work', model: 'small' });
  rerender(false);
  expect(result.current.harness).toBe('codex');
  await act(async () => { await result.current.select({ harness: 'explicit' }); });
  rerender(true);
  expect(result.current.harness).toBe('explicit');
});
