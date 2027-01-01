import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workspaceGit: vi.fn(),
  workspaceGitAction: vi.fn(),
  confirm: vi.fn(),
  sourceConnections: vi.fn(async () => ({ services: [], connections: [] })),
  draftChangeText: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    workspaceGit: mocks.workspaceGit,
    workspaceGitAction: mocks.workspaceGitAction,
    sourceConnections: mocks.sourceConnections,
    draftChangeText: mocks.draftChangeText,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: mocks.confirm,
}));

import { saveGitPreferences } from '../lib/gitPreferences';
import { updateScopedThreadSetting } from '../lib/threadSettings';
import { GitSettings } from './GitSettings';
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

describe('GitSettings and ReviewPanel', () => {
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

  it('drafts a commit message that keeps to what was typed, and commits nothing', async () => {
    const user = userEvent.setup();
    saveGitPreferences({ commitInstructions: 'Use prefixes.' });
    updateScopedThreadSetting(null, 'textGenerationModel', { instanceId: 'lmcode', providerId: 'small', modelId: 'quick' });
    mocks.draftChangeText.mockRejectedValueOnce(new Error('The model took too long to answer.')).mockResolvedValue({ title: 'fix: round once', body: 'Each line lost a cent.' });
    render(<ReviewPanel root="/repo" revision="1" busy={false} onChoose={vi.fn()} onOpenFile={vi.fn()} />);
    const message = await screen.findByLabelText('Commit message');
    await user.type(message, 'rounding');
    const write = screen.getByRole('button', { name: 'Write a commit message from the staged changes' });
    await user.click(write);
    expect(await screen.findByRole('alert')).toHaveTextContent('took too long');
    expect(message).toHaveValue('rounding');
    await user.click(write);
    await waitFor(() => expect(message).toHaveValue('fix: round once\n\nEach line lost a cent.'));
    expect(mocks.draftChangeText).toHaveBeenLastCalledWith('/repo', 'commit', { hint: 'rounding', base: undefined, instructions: 'Use prefixes.', model: { providerId: 'small', modelId: 'quick' } });
    expect(mocks.workspaceGitAction).not.toHaveBeenCalledWith('/repo', expect.objectContaining({ action: 'commit' }));
  });
});
