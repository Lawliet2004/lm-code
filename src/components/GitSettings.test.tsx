import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workspaceGit: vi.fn(),
  workspaceGitAction: vi.fn(),
  confirm: vi.fn(),
  sourceConnections: vi.fn(async () => ({ services: [], connections: [] })),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    workspaceGit: mocks.workspaceGit,
    workspaceGitAction: mocks.workspaceGitAction,
    sourceConnections: mocks.sourceConnections,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: mocks.confirm,
}));

import { GitSettings } from './GitSettings';
import { WorktreesSettings } from './WorktreesSettings';
import { ReviewPanel } from './ReviewPanel';

const baseRepo = {
  repository: true,
  repoRoot: '/repo',
  branch: 'main',
  branches: ['main', 'feature/x'],
  upstream: 'origin/main',
  ahead: 1,
  behind: 0,
  remotes: [{ name: 'origin', url: 'https://example.com/repo.git' }],
  stashes: [{ index: 0, refName: 'stash@{0}', message: 'WIP on main' }],
  worktrees: [
    { path: '/repo', head: 'abcdef1234567', branch: 'main', bare: false, detached: false, main: true },
    { path: '/repo-wt', head: '1234567abcdef', branch: 'feature/x', bare: false, detached: false, main: false },
  ],
  identity: { name: 'Ada', email: 'ada@example.com' },
  ghAvailable: true,
  stagedTree: 'tree123',
  status: 'MM src/app.ts',
  files: [{ path: 'src/app.ts', status: 'MM' }],
  diff: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n',
};

describe('GitSettings, WorktreesSettings, and ReviewPanel', () => {
  beforeEach(() => {
    mocks.workspaceGit.mockReset();
    mocks.workspaceGitAction.mockReset();
    mocks.confirm.mockReset();
    mocks.workspaceGit.mockResolvedValue(baseRepo);
    mocks.workspaceGitAction.mockResolvedValue(baseRepo);
    mocks.confirm.mockResolvedValue(true);
  });

  it('displays repo status, saves local identity, and links to pull requests', async () => {
    const user = userEvent.setup();
    const onOpenReview = vi.fn();
    const onOpenPulls = vi.fn();
    render(<GitSettings root="/repo" onOpenReview={onOpenReview} onOpenPulls={onOpenPulls} />);

    await waitFor(() => expect(screen.getByText(/origin\/main · ↑1 ↓0/)).toBeVisible());
    expect(screen.getByLabelText('Git user name')).toHaveValue('Ada');
    expect(screen.getByLabelText('Git user email')).toHaveValue('ada@example.com');

    await user.click(screen.getByRole('button', { name: 'Save local identity' }));
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'setIdentity',
      name: 'Ada',
      email: 'ada@example.com',
    });

    await user.click(screen.getByRole('button', { name: /^Pull requests/ }));
    expect(onOpenPulls).toHaveBeenCalledOnce();
  });

  it('lists, adds, and removes non-main worktrees in WorktreesSettings', async () => {
    const user = userEvent.setup();
    render(<WorktreesSettings root="/repo" />);

    await waitFor(() => expect(screen.getByText(/Repository worktrees \(2\)/)).toBeVisible());
    expect(screen.queryByRole('button', { name: 'Remove worktree /repo' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Remove worktree /repo-wt' }));
    expect(mocks.confirm).toHaveBeenCalled();
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'worktreeRemove',
      path: '/repo-wt',
      confirmed: true,
    });

    await user.type(screen.getByLabelText('Worktree path'), '../repo-next');
    await user.type(screen.getByLabelText('Worktree branch'), 'feature/next');
    await user.click(screen.getByRole('button', { name: /Add worktree/i }));
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'worktreeAdd',
      path: '../repo-next',
      branch: 'feature/next',
      createBranch: true,
    });
  });

  it('suggests a folder, branches from a chosen base, and opens a worktree', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn(async () => {});
    render(<WorktreesSettings root="/repo" onOpen={onOpen} />);
    await user.click(await screen.findByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith('/repo-wt');
    await user.type(screen.getByLabelText('Worktree branch'), 'fix/login page');
    await user.selectOptions(screen.getByLabelText('Start from'), 'main');
    await user.click(screen.getByRole('button', { name: /Add worktree/i }));
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'worktreeAdd', path: '../repo-fix-login-page', branch: 'fix/login page', createBranch: true, base: 'main',
    });
  });

  it('forces removal only after naming the uncommitted files it deletes', async () => {
    const user = userEvent.setup();
    const reply = mocks.workspaceGitAction.getMockImplementation();
    mocks.workspaceGitAction.mockImplementation(async (root: string, request: { action: string }) =>
      request.action === 'worktreeStatus' ? { worktrees: [{ path: '/repo-wt', changed: 2 }] } : reply ? reply(root, request) : baseRepo);
    render(<WorktreesSettings root="/repo" />);
    expect(await screen.findByText('2 uncommitted')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove worktree /repo-wt' }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.stringContaining('2 uncommitted files'), expect.anything());
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', { action: 'worktreeRemove', path: '/repo-wt', confirmed: true, force: true });
  });

  it('supports stageAll, discard with confirmation, stash, amend, and commit diff in ReviewPanel', async () => {
    const user = userEvent.setup();
    render(
      <ReviewPanel root="/repo" revision="1" busy={false} onChoose={vi.fn()} onOpenFile={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stage all' })).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Stage all' }));
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', { action: 'stageAll' });

    await user.click(screen.getByRole('button', { name: 'Discard src/app.ts' }));
    expect(mocks.confirm).toHaveBeenCalled();
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'discard',
      paths: ['src/app.ts'],
      confirmed: true,
    });

    await user.type(screen.getByLabelText('Commit message'), 'chore: amend message');
    await user.click(screen.getByLabelText('Amend last commit'));
    await user.click(screen.getByRole('button', { name: 'Review and amend' }));
    expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', {
      action: 'commitAmend',
      message: 'chore: amend message',
      expectedTree: 'tree123',
      confirmed: true,
    });
  });
});
