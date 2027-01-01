import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { choose, chosen } from '../test/choose';
import { beforeEach, expect, it, vi } from 'vitest';
import type { HostAbilities, HostInfo } from '../lib/types';
import { GITHUB, hostsChanged, itemName, numberFromUrl } from '../lib/repositoryHost';
import { GitHubSettings } from './GitHubSettings';
import { HostAccounts } from './HostAccounts';
import { PublishRepository } from './PublishRepository';
import { CloneRepository } from './CloneRepository';

const mocks = vi.hoisted(() => ({
  action: vi.fn(), git: vi.fn(), sources: vi.fn(), publish: vi.fn(), clone: vi.fn(), cancel: vi.fn(), confirm: vi.fn(), open: vi.fn(),
  progress: undefined as undefined | ((event: { id: string; phase: string; percent?: number }) => void),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: mocks.confirm, open: mocks.open }));
vi.mock('../lib/api', () => ({
  api: {
    workspaceGitAction: mocks.action, workspaceGit: mocks.git, sourceConnections: mocks.sources, repositoryPublish: mocks.publish,
    repositoryClone: mocks.clone, repositoryCloneCancel: mocks.cancel,
    onCloneProgress: async (handler: typeof mocks.progress) => { mocks.progress = handler; return () => {}; },
  },
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const can = (change: Partial<HostAbilities>): HostAbilities => ({ ...GITHUB.can, ...change });
const time = { createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z' };
const gitlab: HostInfo['host'] = { kind: 'gitlab', label: 'GitLab', host: 'gitlab.com', repo: 'g/r', url: 'https://gitlab.com/g/r', login: 'ada', signIn: 'saved',
  can: can({ requestChanges: false, notPlanned: false, commentReactions: false, mergeMethods: ['squash', 'merge'] }) };
const jira: HostInfo['trackers'][number] = { id: 't1', kind: 'jira', label: 'Jira', key: 'ENG', name: 'Engine', can: can({ statuses: true, issueReactions: false, commentReactions: false, notPlanned: false }) };
const issue = { id: 'ENG-5', number: 5, key: 'ENG-5', status: 'Doing', title: 'Slow start', state: 'OPEN', url: 'https://x.atlassian.net/browse/ENG-5', labels: [], author: { login: 'Ada' }, ...time };
const pull = {
  number: 4, title: 'Fix login', state: 'OPEN', url: 'https://gitlab.com/g/r/-/merge_requests/4', body: '', isDraft: false, author: { login: 'bob' }, labels: [], ...time,
  headRefName: 'fix', headRefOid: 'abc', baseRefName: 'main', additions: 1, deletions: 0, changedFiles: 1, files: [], commits: [], comments: [], reviews: [],
  reviewDecision: '', mergeable: 'UNKNOWN', mergeStateStatus: '', statusCheckRollup: [],
};
let info: HostInfo;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  hostsChanged();
  mocks.confirm.mockResolvedValue(true);
  mocks.git.mockResolvedValue({ branch: 'fix', branches: ['main', 'fix'], files: [] });
  info = { host: gitlab, trackers: [] };
  mocks.action.mockImplementation(async (_root: string, request: { action: string }) => ({
    hostInfo: info,
    ghPullRequests: { pullRequests: [pull], repo: { nameWithOwner: 'g/r' } }, ghPullRequestDetail: { pullRequest: pull },
    ghIssues: { issues: [issue] },
    ghIssueDetail: { issue: { ...issue, body: 'Steps', comments: [], bodyLocked: true,
      events: [{ kind: 'status', actor: { login: 'Ada' }, createdAt: time.createdAt, text: 'Doing' }, { kind: 'note', actor: { login: 'Bo' }, createdAt: time.createdAt, text: 'moved the rank' }],
      statuses: [{ id: '', name: 'Doing', category: 'open' }, { id: '31', name: 'Done', category: 'closed' }] } },
  } as Record<string, unknown>)[request.action] ?? { ok: true });
});

it('speaks the words of the host and hides what it cannot do', async () => {
  render(<GitHubSettings pulls root="/lab" projects={[]} />);
  expect(await screen.findByRole('heading', { name: 'Merge requests' })).toBeVisible();
  expect(screen.queryByLabelText('GitHub account')).toBeNull();
  expect(mocks.action.mock.calls.some(([, r]) => r.action === 'ghAccounts')).toBe(false);
  expect(await screen.findByRole('link', { name: 'Open Fix login on GitLab' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Fix login/ }));
  expect(await screen.findByText('GitLab is still checking whether this can merge.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Request changes' })).toBeNull();
  fireEvent.click(chosen('Merge method'));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Squash and merge', 'Merge commit']);
  fireEvent.click(chosen('Merge method'));
  fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith('Merge #4 into main on GitLab as ada?', { title: 'Merge merge request', kind: 'warning' }));
  expect(await screen.findByText('Merge request merged.')).toBeVisible();
});

it('says that only public data is readable without an account', async () => {
  info = { host: { ...gitlab!, login: null, signIn: null }, trackers: [] };
  const accounts = vi.fn();
  render(<GitHubSettings pulls={false} root="/lab" projects={[]} onOpenAccounts={accounts} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GitLab' }));
  expect(accounts).toHaveBeenCalled();
});

it('offers to publish a project without a remote instead of asking anybody', async () => {
  info = { host: null, trackers: [] };
  render(<GitHubSettings pulls root="/alone" projects={[]} onOpenAccounts={vi.fn()} />);
  expect(await screen.findByText('This project is not on a repository host yet')).toBeVisible();
  expect(screen.queryByRole('button', { name: /New pull request/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Publish or connect' })).toBeVisible();
});

it('reads issues from a tracker, names them its way and moves them between its steps', async () => {
  info = { host: { ...gitlab!, kind: 'bitbucket', label: 'Bitbucket', can: can({ issues: false }) }, trackers: [jira] };
  const start = vi.fn();
  render(<GitHubSettings pulls={false} root="/work" chatRoot="/work" projects={[]} onStartInChat={start} />);
  // Bitbucket has no issues, so the connected project answers.
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/work', { action: 'ghIssues' }, 't1'));
  expect(await screen.findByText('Engine (ENG) · Jira')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: /Slow start.*ENG-5/ }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/work', { action: 'ghIssueDetail', number: 5 }, 't1'));
  expect(await screen.findByRole('heading', { name: 'Slow start ENG-5' })).toBeVisible();
  expect(screen.getByText('moved the rank', { exact: false })).toHaveTextContent('Bo moved the rank');
  expect(screen.getByText('moved this to', { exact: false })).toHaveTextContent('Ada moved this to Doing');
  expect(screen.queryByRole('button', { name: 'Add reaction' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Close issue' })).toBeVisible();
  choose('Status', 'Done');
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/work', { action: 'ghIssueState', number: 5, state: 'status:31' }, 't1'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Fix in chat' }));
  expect(start).toHaveBeenCalledWith(expect.stringMatching(/^Fix issue ENG-5: Slow start[\s\S]*Description from Jira:/));
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Issue description')).toBeDisabled();
});

it('connects a team to a project and shows its issues', async () => {
  mocks.sources.mockImplementation(async (request: { action: string }) => {
    if (request.action === 'scopes') return { scopes: [{ id: 's1', key: 'ENG', name: 'Engine', url: '' }] };
    if (request.action === 'bind') { info = { ...info, trackers: [jira] }; return { id: 't1' }; }
    return services;
  });
  render(<GitHubSettings pulls={false} root="/bind" projects={[]} />);
  await screen.findByRole('combobox', { name: 'Source of issues' });
  choose('Source of issues', 'Linear and Jira…');
  await waitFor(() => expect(chosen('Team or project')).toBeEnabled());
  choose('Team or project', 'Engine (ENG)');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Show its issues' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Show its issues' }));
  await waitFor(() => expect(mocks.sources).toHaveBeenCalledWith({ action: 'bind', root: '/bind', id: 'c1', scope: 's1' }));
  await waitFor(() => expect(mocks.action).toHaveBeenCalledWith('/bind', { action: 'ghIssues' }, 't1'));
  expect(chosen('Source of issues')).toHaveTextContent('Jira: Engine');
});

const service = (kind: string, label: string, more = {}) => ({ kind, label, tracker: false, can: GITHUB.can, environment: false, tool: null,
  form: { address: '', email: false, tokenPage: 'https://x.test/tokens', permissions: 'api' }, ...more });
const services = {
  services: [
    service('github', 'GitHub', { form: null, tool: { name: 'GitHub CLI', login: 'gh auth login', installed: true } }),
    service('gitlab', 'GitLab', { form: { address: 'https://gitlab.com', email: false, tokenPage: '', permissions: 'api' } }),
    service('jira', 'Jira', { tracker: true, can: can({ publish: false, pulls: false }), form: { address: 'https://a.atlassian.net', email: true, tokenPage: '', permissions: '' } }),
  ],
  connections: [{ id: 'c1', kind: 'jira', url: 'https://a.atlassian.net', login: 'me@x.test', name: 'Me' }],
};

it('connects, checks and disconnects accounts without showing the token again', async () => {
  mocks.sources.mockImplementation(async (request: { action: string }) =>
    request.action === 'check' ? { login: 'me@x.test', name: 'Me' }
      : request.action === 'disconnect' ? { ...services, connections: [] }
      : request.action === 'connect' ? { ...services, connections: [...services.connections, { id: 'c2', kind: 'gitlab', url: 'https://gitlab.com', login: 'ada', name: '' }] }
      : services);
  render(<HostAccounts />);
  expect(await screen.findByText('Uses GitHub CLI. Sign in with gh auth login')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Connect GitLab' }));
  const token = screen.getByLabelText('Access token');
  expect(token).toHaveAttribute('type', 'password');
  fireEvent.change(token, { target: { value: 'glpat-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(mocks.sources).toHaveBeenCalledWith({ action: 'connect', kind: 'gitlab', url: '', login: '', token: 'glpat-1' }));
  expect(await screen.findByText('GitLab is connected.')).toBeVisible();
  expect(screen.queryByLabelText('Access token')).toBeNull();
  expect(screen.getByText('ada')).toBeVisible();
  fireEvent.click(screen.getAllByRole('button', { name: 'Check' })[1]);
  expect(await screen.findByText('Jira works. Signed in as Me.')).toBeVisible();
  fireEvent.click(screen.getAllByRole('button', { name: 'Disconnect' })[1]);
  await waitFor(() => expect(mocks.sources).toHaveBeenCalledWith({ action: 'disconnect', id: 'c1' }));
});

it('keeps what was typed when a token is refused', async () => {
  mocks.sources.mockImplementation(async (request: { action: string }) => { if (request.action === 'connect') throw 'GitLab did not accept this token.'; return services; });
  render(<HostAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect GitLab' }));
  fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'git.corp.test' } });
  fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'bad' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('did not accept');
  expect(screen.getByLabelText('Server address')).toHaveValue('git.corp.test');
});

it('publishes a project privately to the chosen owner', async () => {
  mocks.sources.mockImplementation(async (request: { action: string }) => (request.action === 'owners' ? { owners: ['me', 'team'] } : services));
  mocks.publish.mockResolvedValue({ url: 'https://github.com/team/my-app', remote: 'origin' });
  const done = vi.fn();
  render(<PublishRepository root="/home/me/my app" ghAvailable onPublished={done} />);
  fireEvent.click(screen.getByRole('button', { name: /Publish repository/ }));
  await waitFor(() => expect(chosen('Owner')).toBeEnabled());
  // Jira holds issues, not code.
  fireEvent.click(chosen('Host'));
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.click(chosen('Host'));
  choose('Owner', 'team');
  expect(screen.getByLabelText('Name')).toHaveValue('my-app');
  fireEvent.click(screen.getByRole('button', { name: 'Publish privately' }));
  await waitFor(() => expect(done).toHaveBeenCalledWith('https://github.com/team/my-app'));
  expect(mocks.publish).toHaveBeenCalledWith('/home/me/my app', { kind: 'github', connection: undefined, owner: 'team', name: 'my-app', private: true, ssh: false });
});

it('clones, shows how far it is, and can be stopped', async () => {
  let fail: (reason: string) => void = () => {};
  mocks.clone.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; })).mockResolvedValueOnce({ path: '/code/app' });
  const cloned = vi.fn(), close = vi.fn();
  render(<CloneRepository onCloned={cloned} onClose={close} />);
  fireEvent.change(screen.getByLabelText('Repository address'), { target: { value: 'o/app' } });
  fireEvent.change(screen.getByRole('textbox', { name: /Clone into/ }), { target: { value: '/code' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
  await waitFor(() => expect(mocks.clone).toHaveBeenCalledWith(expect.any(String), 'o/app', '/code', undefined, false));
  await waitFor(() => expect(mocks.progress).toBeTruthy());
  act(() => mocks.progress?.({ id: mocks.clone.mock.calls[0][0], phase: 'Receiving objects', percent: 45 }));
  expect(screen.getByRole('status')).toHaveTextContent('Receiving objects · 45%');
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(mocks.cancel).toHaveBeenCalledWith(mocks.clone.mock.calls[0][0]);
  await act(async () => fail('The clone was cancelled.'));
  expect(screen.getByRole('alert')).toHaveTextContent('cancelled');
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
  await waitFor(() => expect(cloned).toHaveBeenCalledWith('/code/app'));
  await waitFor(() => expect(close).toHaveBeenCalled());
});

it('reads the number of a new item from any host\'s address', () => {
  for (const [url, number] of [
    ['https://github.com/o/r/pull/12\n', 12], ['https://gitlab.com/g/r/-/merge_requests/7', 7], ['https://dev.azure.com/o/p/_workitems/edit/88', 88],
    ['https://x.atlassian.net/browse/ENG-5', 5], ['https://linear.app/team/issue/ENG-6/slow-start-2', 6], ['https://x.test/', undefined], [undefined, undefined],
  ] as const) expect(numberFromUrl(url), String(url)).toBe(number);
  expect([itemName({ number: 3 }), itemName({ number: 3, key: 'A-3' })]).toEqual(['#3', 'A-3']);
});
