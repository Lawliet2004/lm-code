import { refreshWatchedPulls } from '../lib/linkedWork';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { choose, chosen } from '../test/choose';
import { beforeEach, expect, it, vi } from 'vitest';
import { GitHubSettings } from './GitHubSettings';

const mocks = vi.hoisted(() => ({ action: vi.fn(), git: vi.fn(), confirm: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: mocks.confirm }));
vi.mock('../lib/api', () => ({
  api: { workspaceGitAction: mocks.action, workspaceGit: mocks.git },
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const row = { number: 9, title: 'Fix layout', state: 'OPEN', labels: [], url: 'https://github.com/o/r/pull/9', updatedAt: '2026-12-17T00:00:00Z', createdAt: '2026-12-16T00:00:00Z', additions: 1, deletions: 1 };
const pr = {
  ...row, body: 'Why it matters', isDraft: false, author: { login: 'ada' }, headRefName: 'fix/layout', headRefOid: 'abc1234def', baseRefName: 'main',
  changedFiles: 1, files: [{ path: 'src/a.ts', additions: 1, deletions: 1 }], commits: [{ oid: 'abc1234def', messageHeadline: 'Fix it', committedDate: row.createdAt }],
  comments: [{ id: 'c', author: { login: 'bob' }, body: 'Later comment', createdAt: '2026-12-17T02:00:00Z' }],
  reviews: [{ id: 'r', author: { login: 'eve' }, body: '', submittedAt: '2026-12-17T01:00:00Z', state: 'APPROVED' }],
  reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }],
};
const issue = { number: 3, title: 'Crash', state: 'OPEN', url: 'https://github.com/o/r/issues/3', body: 'Steps', author: { login: 'ada' }, labels: [{ name: 'bug' }], createdAt: row.createdAt, updatedAt: row.updatedAt, comments: [], events: [] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(true);
  mocks.git.mockResolvedValue({ branch: 'fix/layout', branches: ['main', 'fix/layout'], files: [{ path: 'x', status: ' M' }] });
  mocks.action.mockImplementation(async (_root: string, request: { action: string }) => ({
    ghPullRequests: { pullRequests: [row] }, ghPullRequestDetail: { pullRequest: pr }, ghIssues: { issues: [issue] }, ghIssueDetail: { issue },
    ghPullRequestDiff: { url: pr.url, headRefOid: pr.headRefOid, truncated: false, diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n' },
    ghPullRequestCreate: { ok: true, url: 'https://github.com/o/r/pull/12' },
  } as Record<string, unknown>)[request.action] ?? { ok: true });
});

const openPull = async () => {
  render(<GitHubSettings pulls root="/repo" projects={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: /Fix layout/ }));
  await screen.findByRole('heading', { name: /Fix layout/ });
};

it('shows a pull request with ordered conversation, checks, and a coloured diff', async () => {
  await openPull();
  expect(screen.getByText('Why it matters')).toBeVisible();
  expect(screen.getByText('lint')).toBeVisible();
  const review = within(document.querySelector('.gh-main') as HTMLElement).getByText('eve'), comment = screen.getByText('Later comment');
  expect(review.compareDocumentPosition(comment) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: /Files changed/ }));
  await waitFor(() => expect(document.querySelector('.diff-line.add')).toHaveTextContent('new'));
  expect(document.querySelector('.diff-line.del')).toHaveTextContent('old');
});

it('merges the reviewed commit only after confirmation', async () => {
  mocks.confirm.mockResolvedValueOnce(false);
  await openPull();
  const merge = screen.getByRole('button', { name: 'Merge' });
  fireEvent.click(merge);
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  expect(mocks.action.mock.calls.some(([, r]) => r.action === 'ghPullRequestMerge')).toBe(false);
  fireEvent.click(merge);
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghPullRequestMerge', number: 9, method: 'squash', headOid: 'abc1234def', confirmed: true }));
  expect(await screen.findByText('Pull request merged.')).toBeVisible();
});

it('starts a pull request with the template of the repository', async () => {
  const usual = mocks.action.getMockImplementation()!;
  mocks.action.mockImplementation(async (root: string, request: { action: string; pulls?: boolean }) => request.action === 'templates'
    ? { templates: request.pulls ? [{ name: 'Default', labels: [], body: '## What' }, { name: 'Big change', labels: [], body: '## Plan' }] : [{ name: 'Bug', about: 'Something broke', title: 'Bug: ', labels: ['bug', 'triage'], body: '**Steps**' }, { name: 'Idea', labels: [], body: 'Idea' }] }
    : usual(root, request));
  const view = render(<GitHubSettings pulls root="/repo" projects={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: /New pull request/ }));
  const text = () => screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() => expect(text()).toHaveValue('## What'));
  await choose('Template', 'Big change');
  expect(text()).toHaveValue('## Plan');
  // What the person wrote is not replaced.
  fireEvent.change(text(), { target: { value: '## Plan and more' } });
  await choose('Template', 'None');
  expect(text()).toHaveValue('## Plan and more');
  view.unmount();

  render(<GitHubSettings pulls={false} root="/repo" projects={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: /New issue/ }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Template' })).toBeVisible());
  expect(text()).toHaveValue('');
  await choose('Template', 'Bug');
  expect([(text() as HTMLTextAreaElement).value, (screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value]).toEqual(['**Steps**', 'Bug: ']);
  fireEvent.click(screen.getByRole('button', { name: 'Leave out the label triage' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Bug: it broke' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create issue' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghIssueCreate', title: 'Bug: it broke', body: '**Steps**', labels: ['bug'] }));
});

it('merges the way the Git settings say', async () => {
  localStorage.setItem('lmcode-git-prefs', JSON.stringify({ mergeMethod: 'rebase', withoutAgents: true }));
  mocks.confirm.mockResolvedValueOnce(true);
  await openPull();
  expect(chosen('Merge method')).toHaveTextContent('Rebase and merge');
  fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghPullRequestMerge', number: 9, method: 'rebase', headOid: 'abc1234def', confirmed: true, withoutAgents: true }));
  localStorage.removeItem('lmcode-git-prefs');
});

it('says how to sign in instead of showing what the program printed', async () => {
  mocks.action.mockRejectedValue(new Error('To get started with GitHub CLI, please run: gh auth login Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.'));
  const run = vi.fn();
  render(<GitHubSettings pulls root="/signed-out" projects={[]} onRunCommand={run} />);
  expect(await screen.findByText('Sign in to GitHub')).toBeVisible();
  expect(screen.queryByText(/GH_TOKEN/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in in the terminal' }));
  expect(run).toHaveBeenCalledWith('gh auth login --web');
  const asked = mocks.action.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(mocks.action.mock.calls.length).toBeGreaterThan(asked));
});

it('keeps the draft comment when GitHub rejects it', async () => {
  await openPull();
  const box = screen.getByLabelText('Comment');
  fireEvent.change(box, { target: { value: 'Looks good' } });
  mocks.action.mockRejectedValueOnce('Network down');
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Network down');
  expect(box).toHaveValue('Looks good');
});

it('creates a pull request from the current branch and opens it', async () => {
  render(<GitHubSettings pulls root="/repo" projects={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: /New pull request/ }));
  expect(await screen.findByText(/1 uncommitted file is not part/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My change' } });
  fireEvent.click(screen.getByRole('button', { name: 'Push branch and create' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghPullRequestDetail', number: 12 }));
});

it('filters closed issues and closes an open one', async () => {
  render(<GitHubSettings pulls={false} root="/repo" projects={[]} />);
  await screen.findByText('Crash');
  fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghIssues', state: 'closed' }));
  fireEvent.click(await screen.findByRole('button', { name: /Crash/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Close as completed' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/repo', { action: 'ghIssueState', number: 3, state: 'closed' }));
});

it('loads more pages and keeps them when the first page syncs again', async () => {
  const page = (numbers: number[], next: string | null) => ({ next, counts: { open: 3, closed: 9 }, issues: numbers.map(n => ({ ...issue, number: n, title: `Bug ${n}`, updatedAt: `2026-12-1${n}T00:00:00Z` })) });
  mocks.action.mockImplementation(async (_root: string, request: { after?: string }) => request.after ? page([1], null) : page([3, 2], 'c1'));
  render(<GitHubSettings pulls={false} root="/more" projects={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Bug 1')).toBeVisible();
  expect(mocks.action).toHaveBeenLastCalledWith('/more', { action: 'ghIssues', after: 'c1' });
  const calls = mocks.action.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(mocks.action.mock.calls.length).toBe(calls + 1));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
  expect(screen.getByText('Bug 1')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
});

it('edits labels and the description, and hands an issue to the chat', async () => {
  mocks.action.mockImplementation(async (_root: string, request: { action: string }) =>
    request.action === 'ghIssues' ? { issues: [issue] }
      : request.action === 'ghIssueMeta' ? { labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'docs', color: '0075ca' }], assignableUsers: [], repo: {} }
      : { issue });
  const start = vi.fn();
  render(<GitHubSettings pulls={false} root="/edit" chatRoot="/edit" projects={[]} onStartInChat={start} />);
  fireEvent.click(await screen.findByRole('button', { name: /Crash/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit labels' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'docs' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/edit', { action: 'ghIssueLabels', number: 3, add: ['docs'] }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Issue description'), { target: { value: 'Better steps' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/edit', { action: 'ghIssueEdit', number: 3, title: 'Crash', body: 'Better steps' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Fix in chat' }));
  expect(start).toHaveBeenCalledWith(expect.stringContaining('Fix issue #3: Crash'));
});

it('watches a linked PR, suppresses duplicate notices and saves reviewed files', async () => {
  const notify = vi.fn(), draft = vi.fn();
  render(<GitHubSettings pulls root="/repo" chatRoot="/repo" conversation="work" projects={[]} onStartInChat={draft} />);
  fireEvent.click(await screen.findByRole('button', { name: /Fix layout/ }));
  fireEvent.click(await screen.findByText('Watch in thread'));
  await act(() => refreshWatchedPulls(notify));
  expect(notify).not.toHaveBeenCalled();
  const changed = { pullRequest: { ...pr, reviewDecision: 'CHANGES_REQUESTED' } };
  mocks.action.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
  await act(() => refreshWatchedPulls(notify));
  await act(() => refreshWatchedPulls(notify));
  expect(notify).toHaveBeenCalledExactlyOnceWith('work', expect.stringContaining('Changes requested'));
  fireEvent.click(screen.getByText('Unlink thread'));
  fireEvent.click(screen.getByRole('tab', { name: /Files changed/ }));
  fireEvent.click(await screen.findByLabelText('Viewed src/a.ts'));
  fireEvent.click(screen.getByLabelText('Hide viewed'));
  expect(screen.queryByLabelText('Viewed src/a.ts')).toBeNull();
  fireEvent.click(screen.getByText('Draft review guide in chat'));
  expect(draft).toHaveBeenCalledWith(expect.stringContaining(pr.headRefOid));
  fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
  fireEvent.click(screen.getByRole('tab', { name: /Files changed/ }));
  expect(await screen.findByLabelText('Viewed src/a.ts')).toBeChecked();
});

it('rejects a patch fetched for a newer revision before offering review controls', async () => {
  await openPull();
  mocks.action.mockResolvedValueOnce({ headRefOid: 'another', url: pr.url, diff: 'wrong patch', truncated: false });
  fireEvent.click(screen.getByRole('tab', { name: /Files changed/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('changed while loading');
  expect(screen.queryByText('Guided review')).toBeNull();
  expect(screen.queryByText('wrong patch')).toBeNull();
});

it('orders the actual hunks and shares progress between the guide and full diff', async () => {
  localStorage.removeItem('lmcode.pr.viewed.' + pr.url);
  const draft = vi.fn();
  render(<GitHubSettings pulls root="/repo" chatRoot="/repo" projects={[]} onStartInChat={draft} />);
  fireEvent.click(await screen.findByRole('button', { name: /Fix layout/ }));
  fireEvent.click(await screen.findByLabelText('Investigate lint in chat'));
  expect(draft).toHaveBeenCalledWith(expect.stringContaining(pr.headRefOid));
  expect(screen.queryByLabelText('Investigate build in chat')).toBeNull();
  const patch = (path: string) => 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path + '\n@@ -1 +1 @@\n-old\n+first\n@@ -11 +11 @@\n-old\n+second\n';
  mocks.action.mockResolvedValueOnce({headRefOid: pr.headRefOid, url: pr.url, truncated: false,
    diff: ['package-lock.json', 'src/a.test.ts', 'src/a.ts', 'migrations/items.sql'].map(patch).join('')});
  fireEvent.click(screen.getByRole('tab', { name: /Files changed/ }));
  fireEvent.click(await screen.findByText('Guided review'));
  const guide = within(screen.getByRole('region', { name: 'Guided file review' }));
  expect(guide.getByText('Schema and migrations')).toBeVisible();
  expect(document.querySelector('.diff-line.add')).toHaveTextContent('first');
  fireEvent.click(guide.getByText('Next hunk'));
  expect(document.querySelector('.diff-line.add')).toHaveTextContent('second');
  fireEvent.click(guide.getByLabelText('Viewed migrations/items.sql'));
  fireEvent.click(guide.getByText('Next file'));
  expect(guide.getByText('Implementation')).toBeVisible();
  expect(document.querySelector('.diff-line.add')).toHaveTextContent('first');
  fireEvent.click(screen.getByText('Full diff'));
  expect(screen.getByLabelText('Viewed migrations/items.sql')).toBeChecked();
});
