import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { WorktreeDetails, WorktreeRepository, WorktreeSettings, WorktreeSettingsView } from '../lib/types';

const mocks = vi.hoisted(() => ({
  worktreeSettings: vi.fn(), worktreeOverview: vi.fn(), worktreeDetails: vi.fn(), removeWorktree: vi.fn(), cleanWorktrees: vi.fn(),
  showWorktree: vi.fn(async () => {}), workspaceGitAction: vi.fn(), leaveThreadWorktree: vi.fn(), threadWorktree: vi.fn(), startThreadWorktree: vi.fn(),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: mocks }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => '/fast/trees') }));

import { loadThreadSettings, resolveThreadSettings } from '../lib/threadSettings';
import { ThreadWorktree } from './ThreadWorktree';
import { WorktreesSettings } from './WorktreesSettings';

const settings: WorktreeSettings = {
  location: '', branchPrefix: 'lmcode', startFromRemote: false, submodules: 'recursive', copyFiles: [],
  cleanup: { deletedThreads: false, merged: false, unchanged: false, inactiveDays: null, settledDays: null, keep: 'uncommitted' },
};
const made = { repository: '/repo', path: '/trees/repo/fix-login', folder: '/trees/repo/fix-login', branch: 'lmcode/fix-login', base: 'main', start: 'abc', conversation: 't1', createdAt: Date.now() - 60_000 };
const repository: WorktreeRepository = {
  name: 'app', root: '/repo', projectId: 'p1', resting: 1,
  worktrees: [
    { path: '/repo', branch: 'main', head: 'abcdef1', main: true, detached: false, locked: false, missing: false, threads: [{ id: 't0', title: 'Older work', archived: false, running: false }] },
    { path: made.path, branch: made.branch, head: '1234567', main: false, detached: false, locked: false, missing: false, threads: [{ id: 't1', title: 'Fix the login', archived: false, running: false }], made },
    { path: '/gone', branch: 'old', head: '7654321', main: false, detached: false, locked: false, missing: true, threads: [] },
  ],
};
const details: WorktreeDetails = { edited: 1, new: 1, ignored: 0, bytes: 2048, more: false, subject: 'Fix it', date: '2026-12-30T10:00:00Z', ahead: 2, merged: false, files: [' M src/app.ts', '?? notes.md'] };
let saved: WorktreeSettingsView;

beforeEach(() => {
  localStorage.clear();
  for (const mock of Object.values(mocks)) mock.mockReset();
  saved = { settings, defaultLocation: '/home/ada/.local/share/app/worktrees', report: null };
  mocks.worktreeSettings.mockImplementation(async (next?: WorktreeSettings) => {
    if (next?.branchPrefix === 'a b') throw new Error('Use letters, digits, - _ . and / in the branch prefix.');
    if (next) saved = { ...saved, settings: next };
    return saved;
  });
  mocks.worktreeOverview.mockResolvedValue([repository]);
  mocks.worktreeDetails.mockResolvedValue(details);
  mocks.removeWorktree.mockResolvedValue([{ ...repository, worktrees: [repository.worktrees[0]] }]);
  mocks.workspaceGitAction.mockResolvedValue({ repository: true, branch: 'main', branches: ['main', 'next', made.branch] });
});

it('sets where new threads work for all projects and for one', async () => {
  const user = userEvent.setup();
  render(<WorktreesSettings projects={[{ id: 'p1', name: 'app', path: '/repo' }]} />);
  await user.click(screen.getByRole('radio', { name: 'New worktree' }));
  expect(loadThreadSettings().defaults.newThreadWorkspace).toBe('worktree');
  await user.click(screen.getByRole('combobox', { name: 'Project' }));
  await user.click(screen.getByRole('option', { name: /app/ }));
  expect(screen.getByText('Same as all projects')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: 'Ask each time' }));
  expect(resolveThreadSettings(loadThreadSettings(), 'p1').newThreadWorkspace).toBe('ask');
  await user.click(screen.getByRole('button', { name: 'Reset new threads work in to default' }));
  expect(resolveThreadSettings(loadThreadSettings(), 'p1').newThreadWorkspace).toBe('worktree');
});

it('saves how worktrees are made, and keeps a rejected value in its field', async () => {
  const user = userEvent.setup();
  render(<WorktreesSettings />);
  const prefix = await screen.findByLabelText('Branch prefix');
  await user.clear(prefix);
  await user.type(prefix, 'a b{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Use letters');
  expect(prefix).toHaveValue('a b');
  await user.clear(prefix);
  await user.type(prefix, 'ada{Enter}');
  await waitFor(() => expect(saved.settings.branchPrefix).toBe('ada'));
  await user.type(screen.getByLabelText('Files to copy along'), '.env*, config/*.local{Enter}');
  await waitFor(() => expect(saved.settings.copyFiles).toEqual(['.env*', 'config/*.local']));
  await user.click(screen.getByRole('button', { name: 'Choose a folder for worktrees' }));
  await waitFor(() => expect(saved.settings.location).toBe('/fast/trees'));
});

it('shows what cleanup would do before anything goes', async () => {
  const user = userEvent.setup();
  mocks.cleanWorktrees.mockImplementation(async (apply: boolean) => ({
    at: apply ? Date.now() : 0, removed: [{ path: made.path, branch: made.branch, reason: 'its branch is merged into main', bytes: 1024 }],
    kept: [{ path: '/x', branch: 'lmcode/draft', reason: 'has 2 uncommitted changes', bytes: 0 }], failed: [],
  }));
  render(<WorktreesSettings />);
  expect(await screen.findByRole('button', { name: 'Check now' })).toBeDisabled();
  await user.click(screen.getByRole('switch', { name: 'When its branch is merged' }));
  await waitFor(() => expect(saved.settings.cleanup.merged).toBe(true));
  await user.click(screen.getByRole('button', { name: 'Check now' }));
  expect(await screen.findByText('its branch is merged into main')).toBeInTheDocument();
  expect(screen.getByText('has 2 uncommitted changes')).toBeInTheDocument();
  expect(mocks.cleanWorktrees).toHaveBeenCalledExactlyOnceWith(false);
  await user.click(screen.getByRole('button', { name: 'Remove it' }));
  expect(await screen.findByText(/1 worktree removed, 1.0 KB freed/)).toBeInTheDocument();
  expect(mocks.cleanWorktrees).toHaveBeenLastCalledWith(true);
});

it('lists worktrees with their threads, and names what removing one deletes', async () => {
  const user = userEvent.setup();
  const openThread = vi.fn();
  render(<WorktreesSettings root="/repo" onOpenThread={openThread} />);
  expect(await screen.findByText('Folder missing')).toBeInTheDocument();
  expect(screen.getByText(/1 thread had its worktree cleaned up/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: `More for ${made.branch}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Open its thread' }));
  expect(openThread).toHaveBeenCalledWith('t1');
  await user.click(screen.getByRole('button', { name: `More for ${made.branch}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Remove…' }));
  const panel = await screen.findByRole('group', { name: `Remove ${made.branch}` });
  expect(within(panel).getByText(/2 uncommitted files/)).toBeInTheDocument();
  expect(screen.getByText('src/app.ts')).toBeInTheDocument();
  await user.click(within(panel).getByRole('checkbox'));
  expect(within(panel).getByText(/2 commits that are not merged/)).toBeInTheDocument();
  await user.click(within(panel).getByRole('checkbox'));
  await user.click(within(panel).getByRole('button', { name: 'Remove worktree' }));
  expect(mocks.removeWorktree).toHaveBeenCalledWith(made.path, true, false);
  await waitFor(() => expect(screen.queryByText(made.branch)).toBeNull());
});

it('adds one by hand, next to the project unless told otherwise', async () => {
  const user = userEvent.setup();
  render(<WorktreesSettings />);
  await user.click(await screen.findByRole('button', { name: 'Add worktree' }));
  const form = screen.getByRole('dialog', { name: 'Add a worktree to app' });
  await user.type(within(form).getByLabelText('Branch name'), 'fix/login page');
  await user.click(within(form).getByRole('combobox', { name: 'Start from' }));
  await user.click(await screen.findByRole('option', { name: 'next' }));
  await user.click(within(form).getByRole('button', { name: 'Add worktree' }));
  expect(mocks.workspaceGitAction).toHaveBeenCalledWith('/repo', { action: 'worktreeAdd', path: '../repo-fix-login-page', branch: 'fix/login page', createBranch: true, base: 'next' });
});

it('moves a thread into a worktree and back, and never drops work without asking', async () => {
  const user = userEvent.setup();
  const index = { projects: [], tasks: {} };
  const changed = vi.fn();
  mocks.threadWorktree.mockResolvedValueOnce(null).mockResolvedValue({ ...made, resting: false });
  mocks.startThreadWorktree.mockResolvedValue({ ...made, warning: 'Setup failed: no network', workspace: index });
  mocks.leaveThreadWorktree.mockRejectedValueOnce(new Error('The worktree has 1 uncommitted change. Commit or discard them first.')).mockResolvedValue(index);
  render(<ThreadWorktree conversationId="t1" title="Fix the login" projectPath="/repo" busy={false} onWorkspaceIndex={changed} />);
  await user.click(await screen.findByRole('button', { name: 'Continue in a new worktree' }));
  expect(await screen.findByText('Setup failed: no network')).toBeInTheDocument();
  expect(changed).toHaveBeenCalledWith(index);
  await user.click(screen.getByRole('button', { name: 'Remove worktree' }));
  await user.click(screen.getByRole('button', { name: 'Remove its folder' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The worktree has 1 uncommitted change. Removing the worktree deletes that work.');
  mocks.threadWorktree.mockResolvedValue(null);
  await user.click(screen.getByRole('button', { name: 'Delete and remove' }));
  expect(mocks.leaveThreadWorktree).toHaveBeenLastCalledWith('t1', true, true);
  expect(await screen.findByRole('button', { name: 'Continue in a new worktree' })).toBeInTheDocument();
});
