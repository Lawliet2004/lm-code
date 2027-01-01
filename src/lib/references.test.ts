import { beforeEach, expect, it, vi } from 'vitest';
import { findActiveMention, findThreads } from './mentions';
import { findWork, forgetWork, issueText, pullText, referenceFile } from './references';
import { hostsChanged } from './repositoryHost';
import type { GitAction, GitIssueDetail, GitPullRequestDetail } from './types';

const calls = vi.hoisted(() => ({ git: vi.fn(), thread: vi.fn(async (_id: string) => 'Another thread in LM Code: Login') }));
vi.mock('./api', async original => ({ ...await original<object>(), api: { workspaceGitAction: calls.git, threadReference: calls.thread } }));
const can = { issues: true, pulls: true };
const item = (number: number, title: string, extra = {}) => ({ number, title, url: `https://x/${number}`, labels: [], ...extra });

beforeEach(() => {
  forgetWork(); hostsChanged(); localStorage.clear(); calls.git.mockReset();
  calls.git.mockImplementation(async (_root: string, request: GitAction) => {
    if (request.action === 'hostInfo') return { host: { kind: 'github', label: 'GitHub', can }, trackers: [] };
    if (request.action === 'ghPullRequests') return { pullRequests: request.search ? [item(4, 'Old login work')] : [item(12, 'Fix login'), item(30, 'Dark mode')] };
    if (request.action === 'ghIssues') return { issues: request.search ? [] : [item(121, 'Login button is missing')] };
    if (request.action === 'ghIssueDetail') return { issue: { ...item(121, 'Login: button/missing'), body: 'It is gone.', comments: [], events: [] } };
    throw new Error('not a pull request');
  });
});

it('opens a list for @, $ and #, but not inside words or for ##', () => {
  expect(findActiveMention('see #12')).toMatchObject({ trigger: '#', query: '12', start: 4 });
  expect(findActiveMention('#')).toMatchObject({ trigger: '#', query: '' });
  expect(findActiveMention('##')).toBeNull();
  expect(findActiveMention('a#1')).toBeNull();
  expect(findActiveMention('# Title')).toBeNull();
});

it('finds threads by words of the title or project, the latest first', () => {
  const threads = [{ id: 'a', title: 'Fix login', updatedAt: 1, project: 'Shop' }, { id: 'b', title: 'Login page colors', updatedAt: 5 }, { id: 'c', title: 'Checkout', updatedAt: 9, project: 'Shop' }];
  expect(findThreads(threads, 'login').map(thread => thread.id)).toEqual(['b', 'a']);
  expect(findThreads(threads, 'shop').map(thread => thread.id)).toEqual(['c', 'a']);
  expect(findThreads(threads, '').map(thread => thread.id)).toEqual(['c', 'b', 'a']);
  expect(findThreads(threads, 'nothing')).toEqual([]);
});

it('lists open work by number or word, and searches the host for what is not there', async () => {
  expect((await findWork('/app', '12')).map(work => [work.kind, work.number])).toEqual([['pull', 12], ['issue', 121]]);
  expect((await findWork('/app', '99')).map(work => [work.kind, work.name])).toEqual([['number', '#99']]);
  const lists = calls.git.mock.calls.length;
  expect((await findWork('/app', 'login')).map(work => work.number)).toEqual([121, 12, 4]);
  // Only the search asked again. The first page is kept.
  expect(calls.git.mock.calls.slice(lists).map(([, request]) => request.search)).toEqual(['login', 'login']);
});

it('says why nothing can be listed, and keeps what one half could list', async () => {
  calls.git.mockImplementation(async (_root: string, request: GitAction) => {
    if (request.action === 'hostInfo') return { host: { kind: 'github', label: 'GitHub', can }, trackers: [] };
    if (request.action === 'ghPullRequests') return { pullRequests: [item(1, 'One')] };
    throw new Error('Issues are off.');
  });
  expect(await findWork('/app', '1')).toHaveLength(1);
  forgetWork();
  calls.git.mockImplementation(async (_root: string, request: GitAction) => {
    if (request.action === 'hostInfo') return { host: { kind: 'github', label: 'GitHub', can }, trackers: [] };
    throw new Error('Sign in first.');
  });
  await expect(findWork('/app', '1')).rejects.toThrow('Sign in first.');
});

it('attaches a thread, an issue, and a number that turns out to be an issue', async () => {
  const text = async (file: File) => new Promise<string>(done => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.readAsText(file); });
  const thread = await referenceFile({ kind: 'thread', id: 't1', title: 'Login: part 1/2' });
  expect([thread.name, calls.thread.mock.calls[0][0]]).toEqual(['Thread Login part 1 2.md', 't1']);
  const found = await referenceFile({ kind: 'number', root: '/app', number: 121, title: '', name: '#121', service: 'GitHub' });
  expect(found.name).toBe('Issue 121 Login button missing.md');
  expect(await text(found)).toContain('Issue #121 on GitHub: Login: button/missing');
});

it('writes a pull request with its files and newest comments, within a limit', () => {
  const pr = { ...item(12, 'Fix login'), body: 'Adds the button.', state: 'OPEN', isDraft: false, headRefName: 'fix', baseRefName: 'main', additions: 5, deletions: 1, changedFiles: 1,
    files: [{ path: 'src/a.ts', additions: 5, deletions: 1 }], comments: [{ id: '1', body: 'x'.repeat(59_900), createdAt: '2026-01-01T00:00:00Z', author: { login: 'ann' } }, { id: '2', body: 'Looks good', createdAt: '2026-01-03T00:00:00Z', author: { login: 'bob' } }],
    reviews: [{ id: '3', body: 'Please rename', state: 'CHANGES_REQUESTED', submittedAt: '2026-01-02T00:00:00Z', author: null }] } as unknown as GitPullRequestDetail;
  const text = pullText(pr, 'GitHub');
  expect(text).toContain('State: open. fix into main. +5 −1 in 1 file.');
  expect(text).toContain('- src/a.ts (+5 −1)');
  expect(text).toMatch(/Someone \(changes requested\), 2026-01-02:\nPlease rename\n\nbob, 2026-01-03:\nLooks good$/);
  expect(text).not.toContain('xxxx');
  expect(text).toContain('1 earlier left out');
  expect(issueText({ ...item(3, 'Crash', { key: 'ENG-3', state: 'OPEN', labels: [{ name: 'bug', color: '' }] }), body: '', comments: [], events: [] } as unknown as GitIssueDetail, 'Linear')).toBe('Issue ENG-3 on Linear: Crash\nhttps://x/3\nState: open. Labels: bug.');
});
