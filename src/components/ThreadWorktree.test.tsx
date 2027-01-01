import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { ThreadWorktree } from './ThreadWorktree';

const calls = vi.hoisted(() => ({ threadWorktree: vi.fn(), leaveThreadWorktree: vi.fn(async () => ({ projects: [], tasks: {} })), startThreadWorktree: vi.fn(async () => ({ workspace: { projects: [], tasks: {} } })) }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: calls }));
const place = { path: '/trees/fix', folder: '/trees/fix', branch: 'lmcode/fix', base: 'main', resting: false };
const show = (onNewThread = vi.fn()) => { render(<ThreadWorktree conversationId="t" title="Fix" busy={false} onWorkspaceIndex={vi.fn()} onNewThread={onNewThread} />); return onNewThread; };
beforeEach(() => vi.clearAllMocks());

it('starts another thread in the worktree of this one', async () => {
  calls.threadWorktree.mockResolvedValue({ ...place, owner: null, guests: 0 });
  const onNewThread = show();
  await userEvent.click(await screen.findByRole('button', { name: 'New thread in this worktree' }));
  expect(onNewThread).toHaveBeenCalledWith('lmcode/fix');
  expect(screen.getByRole('button', { name: 'Remove worktree' })).toBeEnabled();
});

it('does not offer to remove a worktree that others work in', async () => {
  calls.threadWorktree.mockResolvedValue({ ...place, owner: null, guests: 2 });
  show();
  expect(await screen.findByText('A copy of the project, shared with 2 other threads')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Remove worktree' })).toBeNull();
});

it('lets a guest go back or get its own', async () => {
  calls.threadWorktree.mockResolvedValue({ ...place, owner: 'Fix the footer', guests: 0 });
  show();
  expect(await screen.findByText('Shared with “Fix the footer”')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Own worktree' }));
  expect(calls.startThreadWorktree).toHaveBeenCalledWith('t', { message: 'Fix', setup: undefined });
  await userEvent.click(screen.getByRole('button', { name: 'Back to the project' }));
  expect(calls.leaveThreadWorktree).toHaveBeenCalledWith('t', false, false);
});
