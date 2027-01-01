import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { reviewDrafts } from '../lib/reviewDrafts';
import type { GitAction, GitPullRequestDetail, ReviewThread } from '../lib/types';
import { PullRequestDetail } from './GitHubDetail';
import { fixPrompt, lostDrafts } from './PullReview';

const calls = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: { workspaceGitAction: calls.action, workspaceGit: async () => ({ branch: 'fix', branches: ['fix', 'main', 'next'], files: [] }) } }));

const url = 'https://github.com/o/r/pull/9';
const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,4 +1,4 @@\n one\n-old\n+new\n three\n four\n';
const pr = { number: 9, title: 'Fix layout', url, state: 'OPEN', isDraft: false, body: 'Why', author: { login: 'ada' }, headRefName: 'fix', headRefOid: 'abc1234', baseRefName: 'main', labels: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  additions: 1, deletions: 1, changedFiles: 1, files: [{ path: 'src/a.ts', additions: 1, deletions: 1 }], commits: [], comments: [], reviews: [], reviewDecision: '', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/70/job/71' }] } as unknown as GitPullRequestDetail;
const thread = (id: string, more: Partial<ReviewThread> = {}): ReviewThread => ({ id, path: 'src/a.ts', line: 2, side: 'after', resolved: false, outdated: false, canResolve: true, canReply: true, hunk: '@@ -1,2 +1,2 @@\n one\n-old\n+new',
  comments: [{ id: `${id}c`, author: 'eve', body: 'Why **new**?', createdAt: '2026-01-02T00:00:00Z', url }], ...more });
let threads: ReviewThread[];
let shown: string;

beforeEach(() => {
  localStorage.clear(); calls.action.mockReset();
  threads = []; shown = diff;
  calls.action.mockImplementation(async (_root: string, request: GitAction) => {
    switch (request.action) {
      case 'ghPullRequestDetail': return { pullRequest: pr };
      case 'ghPullRequestDiff': return { diff: shown, truncated: false, url, headRefOid: pr.headRefOid };
      case 'ghPullRequestThreads': return { threads, more: 0 };
      case 'ghPullRequestThreadResolve': threads = threads.map(item => (item.id === request.threadId ? { ...item, resolved: request.resolved } : item)); return { ok: true };
      case 'ghCheckLog': return { log: 'line one\nerror: it broke' };
      default: return { ok: true };
    }
  });
});
const sent = (name: string) => calls.action.mock.calls.map(([, request]) => request as GitAction).filter(request => request.action === name);
const onStartInChat = vi.fn();
const open = () => render(<PullRequestDetail root="/repo" number={9} onBack={vi.fn()} onChanged={vi.fn()} onStartInChat={onStartInChat} />);
const files = async () => { await userEvent.click(await screen.findByRole('tab', { name: /Files changed/ })); await waitFor(() => expect(document.querySelector('.diff-line.add')).not.toBeNull()); };

it('collects comments on lines and sends them with the verdict as one review', async () => {
  open();
  await files();
  await userEvent.click(screen.getByRole('button', { name: 'Comment on line 2' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Comment on src/a.ts:2' }), 'Name it better');
  await userEvent.click(screen.getByRole('button', { name: 'Add to review' }));
  expect(screen.getByText('Not sent yet')).toBeVisible();
  // Nobody has seen it so far, and closing the page does not lose it.
  expect(sent('ghPullRequestReview')).toEqual([]);
  expect(reviewDrafts(url)).toMatchObject([{ path: 'src/a.ts', side: 'after', line: 2, text: 'new', body: 'Name it better' }]);
  // Lines 3 to 4 exist before and after the change.
  await userEvent.click(screen.getByRole('button', { name: 'Comment on line 3 before the change' }));
  fireEvent.click(screen.getByRole('button', { name: 'Comment on line 4 before the change' }), { shiftKey: true });
  await userEvent.type(screen.getByPlaceholderText('Comment on lines 3 to 4'), 'Both');
  fireEvent.keyDown(screen.getByPlaceholderText('Comment on lines 3 to 4'), { key: 'Enter', ctrlKey: true });

  await userEvent.click(screen.getByRole('button', { name: 'Finish review (2)' }));
  await userEvent.click(screen.getByRole('radio', { name: 'Request changes' }));
  expect(screen.getByRole('button', { name: 'Send with 2 comments' })).toBeDisabled();
  await userEvent.type(screen.getByRole('textbox', { name: 'Review summary' }), 'Almost');
  await userEvent.click(screen.getByRole('button', { name: 'Send with 2 comments' }));
  await waitFor(() => expect(sent('ghPullRequestReview')).toEqual([{ action: 'ghPullRequestReview', number: 9, event: 'requestChanges', body: 'Almost', headOid: 'abc1234', comments: [
    { path: 'src/a.ts', side: 'after', line: 2, body: 'Name it better' }, { path: 'src/a.ts', side: 'before', line: 4, startLine: 3, otherLine: 4, body: 'Both' }] }]));
  await waitFor(() => expect(reviewDrafts(url)).toEqual([]));
});

it('keeps everything when sending fails', async () => {
  open();
  await files();
  await userEvent.click(screen.getByRole('button', { name: 'Comment on line 2' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'Comment on src/a.ts:2' }), 'Hm');
  await userEvent.click(screen.getByRole('button', { name: 'Add to review' }));
  await userEvent.click(screen.getByRole('button', { name: 'Finish review (1)' }));
  calls.action.mockRejectedValueOnce(new Error('Nothing was sent.'));
  await userEvent.click(screen.getByRole('button', { name: 'Send with 1 comment' }));
  expect(await screen.findByText('Nothing was sent.')).toBeVisible();
  expect(reviewDrafts(url)).toHaveLength(1);
});

it('shows conversations with their code, answers and resolves them, and hands them to the chat', async () => {
  threads = [thread('A'), thread('B', { path: 'src/b.ts', line: null, outdated: true }), thread('C', { resolved: true })];
  open();
  const list = within(await screen.findByRole('region', { name: 'Comments on the code' }));
  expect(list.getByText('2 open')).toBeVisible();
  const card = within(list.getByRole('article', { name: 'Comments on src/a.ts:2' }));
  expect(card.getByText('new', { selector: 'strong' })).toBeInTheDocument();
  await userEvent.click(card.getByRole('button', { name: 'Reply' }));
  await userEvent.type(card.getByRole('textbox', { name: 'Reply on src/a.ts:2' }), 'Because');
  await userEvent.click(card.getByRole('button', { name: 'Reply and resolve' }));
  await waitFor(() => expect(sent('ghPullRequestThreadResolve')).toEqual([{ action: 'ghPullRequestThreadResolve', threadId: 'A', resolved: true }]));
  expect(sent('ghPullRequestThreadReply')).toEqual([{ action: 'ghPullRequestThreadReply', threadId: 'A', body: 'Because' }]);
  expect(await list.findByText('1 open')).toBeVisible();
  await userEvent.click(within(list.getByRole('article', { name: 'Comments on src/b.ts' })).getByRole('button', { name: 'Fix in chat' }));
  expect(onStartInChat.mock.calls[0][0]).toContain('> Why **new**?');
  expect(fixPrompt(pr, [threads[0]])).toMatch(/Address this review comment on #9: Fix layout[\s\S]*1\. src\/a\.ts:2/);
});

it('puts conversations under their line, but not when the line is gone', async () => {
  threads = [thread('A'), thread('B', { outdated: true })];
  open();
  await files();
  await waitFor(() => expect(document.querySelectorAll('.diff-under .review-card')).toHaveLength(1));
  expect(document.querySelector('.gh-file-said')).toHaveTextContent('2');
});

it('does not send a comment whose line changed since it was written', async () => {
  localStorage.setItem(`lmcode.pr.drafts.${url}`, JSON.stringify([{ id: 'd', path: 'src/a.ts', side: 'after', line: 2, text: 'something else', body: 'Old remark' }]));
  open();
  await files();
  await userEvent.click(screen.getByRole('button', { name: 'Finish review (1)' }));
  expect(screen.getByRole('alert')).toHaveTextContent('This comment has lost its line');
  expect(screen.getByRole('button', { name: 'Send with 1 comment' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(reviewDrafts(url)).toEqual([]);
  expect(lostDrafts([{ id: 'x', path: 'src/a.ts', side: 'before', line: 2, text: 'old', body: '' }], [{ path: 'src/a.ts', diff }])).toEqual([]);
});

it('shows why a check failed and runs it again', async () => {
  open();
  await userEvent.click(await screen.findByRole('button', { name: 'Log of test' }));
  expect(await screen.findByText(/error: it broke/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Run failed checks again' }));
  await waitFor(() => expect(sent('ghCheckRerun')).toEqual([{ action: 'ghCheckRerun', run: 70 }]));
  await userEvent.click(screen.getByRole('button', { name: 'Investigate test in chat' }));
  await waitFor(() => expect(onStartInChat.mock.calls[onStartInChat.mock.calls.length - 1][0]).toContain('> error: it broke'));
});
