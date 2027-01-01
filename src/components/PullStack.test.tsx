import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { GitAction } from '../lib/types';
import { choose, chosen } from '../test/choose';
import { PullRequestDetail } from './GitHubDetail';

const calls = vi.hoisted(() => ({ action: vi.fn(), confirm: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: calls.confirm }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: { workspaceGitAction: calls.action, workspaceGit: async () => ({ branch: 'b', branches: ['a', 'b', 'main'], files: [] }) } }));

const row = (number: number, headRefName: string, baseRefName: string) => ({ number, title: `Step ${number}`, state: 'OPEN', url: `https://github.com/o/r/pull/${number}`, labels: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', isDraft: false, headRefName, baseRefName });
const full = (item: ReturnType<typeof row>) => ({ ...item, body: 'Why', author: { login: 'ada' }, headRefOid: 'abc1234', additions: 1, deletions: 1, changedFiles: 1, files: [], commits: [], comments: [], reviews: [], reviewDecision: '', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [] });
let pulls: ReturnType<typeof row>[];
beforeEach(() => {
  pulls = [row(3, 'c', 'b'), row(2, 'b', 'a'), row(1, 'a', 'main')];
  calls.confirm.mockReset().mockResolvedValue(true);
  calls.action.mockReset().mockImplementation(async (_root: string, request: GitAction) => {
    if (request.action === 'ghPullRequestDetail') return { pullRequest: full(pulls.find(item => item.number === request.number)!) };
    if (request.action === 'ghPullRequests') return request.after ? { pullRequests: pulls.slice(2) } : { pullRequests: pulls.slice(0, 2), next: 'more' };
    if (request.action === 'ghPullRequestThreads') return { threads: [], more: 0 };
    return { ok: true };
  });
});
const sent = (name: string) => calls.action.mock.calls.map(([, request]) => request as GitAction).filter(request => request.action === name);

it('shows the whole stack, opens another layer and says what comes first', async () => {
  const onOpen = vi.fn();
  render(<PullRequestDetail root="/repo" number={2} onBack={vi.fn()} onChanged={vi.fn()} onOpen={onOpen} />);
  const stack = await screen.findByRole('region', { name: 'Stack' });
  await waitFor(() => expect(within(stack).getAllByRole('button').map(item => item.textContent)).toEqual(['Step 3 #3', 'Step 2 #2', 'Step 1 #1']));
  expect(within(stack).getByRole('button', { name: /Step 2/ })).toBeDisabled();
  expect(screen.getByRole('region', { name: 'Merge' })).toHaveTextContent('Merge #1 first.');
  await userEvent.click(within(stack).getByRole('button', { name: /Step 3/ }));
  expect(onOpen).toHaveBeenCalledWith(3);
});

it('moves what was on top after a merge, but only when asked', async () => {
  calls.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  render(<PullRequestDetail root="/repo" number={1} onBack={vi.fn()} onChanged={vi.fn()} />);
  await screen.findByRole('region', { name: 'Stack' });
  await userEvent.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(calls.confirm).toHaveBeenCalledTimes(2));
  expect(calls.confirm.mock.calls[1][0]).toBe('#2 was on top of this one. Point it at main now?');
  expect(sent('ghPullRequestBase')).toEqual([]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Merge' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(sent('ghPullRequestBase')).toEqual([{ action: 'ghPullRequestBase', number: 2, base: 'main' }]));
});

it('changes the base branch', async () => {
  render(<PullRequestDetail root="/repo" number={3} onBack={vi.fn()} onChanged={vi.fn()} />);
  await waitFor(() => expect(chosen('Base branch')).toHaveTextContent('b'));
  choose('Base branch', 'main');
  await waitFor(() => expect(sent('ghPullRequestBase')).toEqual([{ action: 'ghPullRequestBase', number: 3, base: 'main' }]));
});
