import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { AlsoModels } from '../components/AlsoModels';
import { alsoModels, setAlsoModels } from '../lib/alsoModels';
import { forgetPlace, getPlace } from '../lib/newThreadPlace';
import { choose } from '../test/choose';
import type { ProviderHub } from './useProviderHub';
import { useParallelThreads, type ParallelTask } from './useParallelThreads';

const calls = vi.hoisted(() => ({
  createConversation: vi.fn(), saveTaskMeta: vi.fn(async () => ({ projects: [], tasks: {} })), renameConversation: vi.fn(async () => {}),
  saveConversationModel: vi.fn(async () => {}), saveConversationTools: vi.fn(async () => {}), startThreadWorktree: vi.fn(), sendMessage: vi.fn(),
}));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: calls }));

const claude = { instanceId: 'claude', modelId: 'opus', label: 'Opus' };
const api = { instanceId: 'lmcode', providerId: 'router', modelId: 'big', label: 'Big' };
const task: ParallelTask = { content: 'Fix the login', title: 'Fix the login', projectId: 'p', base: 'main', setup: 'npm ci', planMode: false,
  tools: { sources: ['__workspace'], tools: [], accessMode: 'fullAccess' }, agent: { harness: 'claude', approvalMode: 'full_auto' } };

function setup() {
  const update = vi.fn(), restore = vi.fn(), setData = vi.fn();
  const pendingSends = { current: new Map() }, recoveredRuns = { current: new Map() };
  const { result } = renderHook(() => useParallelThreads({ sessions: { update }, pendingSends, recoveredRuns, setData, setWorkspaceIndex: vi.fn(), restore }));
  return { start: result.current, update, restore, pendingSends, setData };
}

beforeEach(() => {
  vi.clearAllMocks();
  setAlsoModels([]);
  forgetPlace('t1', 't2', 'project:p');
  let made = 0;
  calls.createConversation.mockImplementation(async () => ({ id: `t${++made}`, title: 'New conversation', updatedAt: 1 }));
  calls.startThreadWorktree.mockResolvedValue({ workspace: { projects: [], tasks: {} }, warning: null });
  calls.sendMessage.mockResolvedValue(undefined);
});

it('gives each model a thread and a worktree, and sends the same message', async () => {
  const { start, pendingSends } = setup();
  await act(async () => { expect(await start([claude, api], task)).toEqual([]); });
  await waitFor(() => expect(calls.sendMessage).toHaveBeenCalledTimes(2));
  expect(calls.createConversation.mock.calls).toEqual([
    ['p', { harness: 'claude', model: 'opus', reasoningEffort: null, approvalMode: 'full_auto' }], ['p', { harness: 'lmcode' }]]);
  expect(calls.renameConversation.mock.calls).toEqual([['t1', 'Fix the login · Opus'], ['t2', 'Fix the login · Big']]);
  expect(calls.startThreadWorktree).toHaveBeenCalledWith('t1', { message: 'Fix the login', base: 'main', setup: 'npm ci' });
  expect(calls.saveConversationModel).toHaveBeenCalledWith('t2', { providerId: 'router', modelId: 'big' });
  // LM Code's own tools belong to its API models only.
  expect(calls.sendMessage.mock.calls.map(call => [call[0], call[1], call[3]])).toEqual([['t1', 'Fix the login', []], ['t2', 'Fix the login', ['__workspace']]]);
  await waitFor(() => expect(pendingSends.current.size).toBe(0));
});

it('keeps the message in a thread whose worktree could not be made, and lets the others go on', async () => {
  calls.startThreadWorktree.mockRejectedValueOnce(new Error('Git could not create the worktree.'));
  const { start, update, restore } = setup();
  await act(async () => { await start([claude, api], task); });
  await waitFor(() => expect(restore).toHaveBeenCalledWith('t1', 'Fix the login'));
  expect(update).toHaveBeenCalledWith('t1', expect.objectContaining({ generating: false, error: 'Git could not create the worktree.' }));
  // Sending again from there makes the worktree first.
  expect(getPlace('t1')).toEqual({ mode: 'worktree', base: 'main' });
  await waitFor(() => expect(calls.sendMessage.mock.calls.map(call => call[0])).toEqual(['t2']));
});

it('does not send once the person stopped a thread that was still being prepared', async () => {
  let ready = (_value: unknown) => {};
  calls.startThreadWorktree.mockReturnValueOnce(new Promise(resolve => { ready = resolve; }));
  const { start, pendingSends, restore } = setup();
  await act(async () => { await start([claude], task); });
  pendingSends.current.get('t1').cancelled = true;
  await act(async () => { ready({ workspace: { projects: [], tasks: {} } }); });
  await waitFor(() => expect(restore).toHaveBeenCalled());
  expect(calls.sendMessage).not.toHaveBeenCalled();
});

it('names a model that could not even get a thread', async () => {
  calls.createConversation.mockRejectedValueOnce(new Error('No such account.'));
  const { start } = setup();
  await act(async () => { expect(await start([claude], task)).toEqual(['Opus: No such account.']); });
});

it('picks models next to the place, and then plans a worktree', async () => {
  const hub = { snapshot: { config: { instances: [{ id: 'claude', driver: 'claude', enabled: true, displayName: 'Claude', reasoningEffort: '' }] },
    statuses: [{ instanceId: 'claude', connected: true, models: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }] }] } } as unknown as ProviderHub;
  render(<AlsoModels placeKey="project:p" sources={{ hub }} />);
  await choose('Also send to', 'Sonnet');
  expect(alsoModels().map(model => model.modelId)).toEqual(['sonnet']);
  expect(getPlace('project:p')).toEqual({ mode: 'worktree' });
  await userEvent.click(screen.getByRole('button', { name: 'Do not send to Sonnet' }));
  expect(alsoModels()).toEqual([]);
});
