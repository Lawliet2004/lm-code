import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
const notify = vi.hoisted(() => vi.fn());
vi.mock('../lib/notify', () => ({ notify }));
import type { Conversation, Message, ToolApproval } from '../lib/types';
import { useRunNotifications } from './useRunNotifications';
import { emptySessionRun, type SessionRun } from './useSessionRuns';

const threads = [{ id: 'a', title: 'Fix the cart' }] as Conversation[];
const run = (values: Partial<SessionRun>): SessionRun => ({ ...emptySessionRun(), ...values });
const follow = (first: Partial<SessionRun>) => {
  const hook = renderHook(({ runs }: { runs: Record<string, SessionRun> }) => useRunNotifications(runs, threads, { current: null }, () => true), { initialProps: { runs: { a: run(first) } } });
  return (next: Partial<SessionRun>) => hook.rerender({ runs: { a: run(next) } });
};
beforeEach(() => notify.mockReset());

it('tells about an answer, a failure and a question', () => {
  const next = follow({ generating: true });
  next({ generating: true, approvals: [{ id: 'x' }] as unknown as ToolApproval[] });
  next({ messages: [{ role: 'assistant', content: 'Fixed.', status: 'complete' }] as Message[] });
  next({ generating: true });
  next({ error: 'No connection.' });
  expect(notify.mock.calls.map(([kind, about]) => [kind, about.text])).toEqual([['needed', undefined], ['done', 'Fixed.'], ['failed', 'No connection.']]);
});

it('leaves the end of a scheduled task to the task, but not its questions', () => {
  const next = follow({ generating: true, scheduled: true });
  next({ generating: true, scheduled: true, approvals: [{ id: 'x' }] as unknown as ToolApproval[] });
  next({ scheduled: false });
  expect(notify.mock.calls.map(([kind]) => kind)).toEqual(['needed']);
  // The next answer in the same thread is an ordinary one.
  next({ generating: true });
  next({});
  expect(notify).toHaveBeenLastCalledWith('done', expect.anything());
});
