import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), repositories: vi.fn(), index: vi.fn(), git: vi.fn() }));
vi.mock('../lib/api', () => ({
  nativeAvailable: true, errorMessage: (e: unknown) => String(e instanceof Error ? e.message : e),
  api: { rewindPreview: mocks.preview, rewindApply: mocks.apply, threadRepositories: mocks.repositories, workspaceIndex: mocks.index, workspaceGit: mocks.git },
}));
import { RewindFiles } from './RewindFiles';
import { ThreadRepositories } from './ThreadRepositories';

afterEach(() => vi.resetAllMocks());
const plan = { restore: ['a.ts'], remove: ['new.ts'], kept: [{ path: 'mine.ts', reason: 'It was also changed outside.' }], turns: 2, token: 't1' };

it('shows every file before it rewinds the reviewed state', async () => {
  mocks.preview.mockResolvedValue(plan);
  mocks.apply.mockResolvedValue({ changed: 2, failed: [] });
  const onEdit = vi.fn();
  render(<RewindFiles conversationId="chat" messageId="m1" onEdit={onEdit} onClose={vi.fn()} />);
  expect(await screen.findByText('mine.ts')).toBeInTheDocument();
  expect(mocks.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Rewind 2 files', hidden: true }));
  expect(await screen.findByText(/2 files put back/)).toBeInTheDocument();
  expect(mocks.apply).toHaveBeenCalledWith('chat', 'm1', 't1');
  fireEvent.click(screen.getByRole('button', { name: 'Edit message in a new thread', hidden: true }));
  expect(onEdit).toHaveBeenCalled();
});

it('reviews again when the files changed in the meantime', async () => {
  mocks.preview.mockResolvedValueOnce(plan).mockResolvedValue({ ...plan, restore: [], token: 't2' });
  mocks.apply.mockRejectedValue(new Error('The files changed since you reviewed them.'));
  render(<RewindFiles conversationId="chat" messageId="m1" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Rewind 2 files', hidden: true }));
  expect(await screen.findByText(/changed since you reviewed/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Rewind 1 file', hidden: true })).toBeEnabled();
});

it('adds, reviews and removes a repository', async () => {
  const web = { path: '/web', name: 'web', branch: 'main', changed: 1, problem: null };
  mocks.index.mockResolvedValue({ projects: [{ id: 'a', name: 'app', path: '/app' }, { id: 'w', name: 'web', path: '/web' }], tasks: {} });
  mocks.repositories.mockImplementation(async (_id: string, paths?: string[]) => paths?.length ? [web] : []);
  mocks.git.mockResolvedValue({ diff: 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n' });
  render(<ThreadRepositories conversationId="chat" workspacePath="/app" busy={false} revision="1" />);
  const add = await screen.findByLabelText('Add a repository to this thread');
  fireEvent.click(add);
  expect(screen.queryByRole('option', { name: /app/ })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /web/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review changes in web' }));
  expect(await screen.findByText('x.ts')).toBeInTheDocument();
  expect(mocks.git).toHaveBeenCalledWith(undefined, '/web');
  fireEvent.click(screen.getByRole('button', { name: 'Remove web from this thread' }));
  await waitFor(() => expect(mocks.repositories).toHaveBeenLastCalledWith('chat', []));
});
