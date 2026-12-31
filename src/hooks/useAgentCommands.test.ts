import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { useAgentCommands } from './useAgentCommands';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (error: unknown) => String(error instanceof Error ? error.message : error),
  api: { listAgentCommands: vi.fn() },
}));

const ask = vi.mocked(api.listAgentCommands);
const goal = { name: 'goal', invocation: '/goal', description: '', kind: 'command' as const };
const use = (props: { conversationId?: string | null; harness?: string; projectId?: string } = {}) =>
  renderHook(({ conversationId = null, harness = 'antigravity', projectId = 'p' }) =>
    useAgentCommands({ enabled: true, conversationId, projectId, agent: { harness } }), { initialProps: props });

beforeEach(() => { ask.mockReset(); });

it('asks an agent once however often a menu is typed in, and never before', async () => {
  ask.mockResolvedValue([goal]);
  const { result } = use();
  expect(ask).not.toHaveBeenCalled();
  act(() => { result.current.load(); result.current.load(); });
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.items).toEqual([goal]));
  act(() => result.current.load());
  expect(result.current.loading).toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith(null, 'p', { harness: 'antigravity' });
});

it('never shows the list of another agent', async () => {
  let answer: (list: typeof goal[]) => void = () => {};
  ask.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const { result, rerender } = use();
  act(() => result.current.load());
  rerender({ harness: 'claude' });
  await act(async () => answer([goal]));
  expect(result.current.items).toEqual([]);
  rerender({ harness: 'antigravity' });
  expect(result.current.items).toEqual([goal]);
});

it('reports a failure and does not restart the agent with every letter', async () => {
  ask.mockRejectedValue(new Error('Sign in first.'));
  const { result } = use();
  act(() => result.current.load());
  await waitFor(() => expect(result.current.error).toBe('Sign in first.'));
  act(() => result.current.load());
  expect(ask).toHaveBeenCalledTimes(1);
  expect(result.current.error).toBe('Sign in first.');
});
