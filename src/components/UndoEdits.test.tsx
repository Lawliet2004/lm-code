import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { UndoEdits } from './UndoEdits';

const api = vi.hoisted(() => ({
  listSnapshots: vi.fn(), getStagedRevert: vi.fn(), stageRevert: vi.fn(),
  discardRevert: vi.fn(), commitRevert: vi.fn(), editorRead: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, errorMessage: (e: Error) => e.message }));

const file = { path: 'src/main.ts', sha256: 'a'.repeat(64), deleted: false };
const snapshot = { id: 'before', conversationId: 'thread', files: [file], skipped: [] };
const change = { kind: 'edit', path: file.path, beforeSha256: file.sha256, sha256: 'b'.repeat(64) };
const props = { root: '/workspace', conversationId: 'thread', changes: [change] };

beforeEach(() => {
  vi.resetAllMocks();
  api.listSnapshots.mockResolvedValue([snapshot]);
  api.getStagedRevert.mockResolvedValue(null);
  api.stageRevert.mockResolvedValue({ id: 'stage', conversationId: 'thread', snapshotId: 'before', paths: [file.path] });
  api.editorRead.mockResolvedValue({ sha256: change.sha256 });
  api.commitRevert.mockResolvedValue({ failed: [] });
});

async function confirmUndo() {
  render(<UndoEdits {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(api.stageRevert).not.toHaveBeenCalled();
  expect(screen.getByText(file.path)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm undo' }));
}

it('restores only matching edits after confirmation and a current version check', async () => {
  await confirmUndo();
  expect(await screen.findByRole('status')).toHaveTextContent('Edits undone');
  expect(api.stageRevert).toHaveBeenCalledWith('thread', 'before');
  expect(api.editorRead).toHaveBeenCalledWith('/workspace', file.path);
  expect(api.commitRevert).toHaveBeenCalledWith('stage');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('will not overwrite a later edit', async () => {
  api.editorRead.mockResolvedValue({ sha256: 'changed' });
  await confirmUndo();
  expect(await screen.findByRole('status')).toHaveTextContent('Nothing was undone');
  expect(api.discardRevert).toHaveBeenCalledWith('stage');
  expect(api.commitRevert).not.toHaveBeenCalled();
});

it('leaves any existing snapshot review alone', async () => {
  api.getStagedRevert.mockResolvedValue({ id: 'pending' });
  await confirmUndo();
  expect(await screen.findByRole('status')).toHaveTextContent('pending revert');
  expect(api.stageRevert).not.toHaveBeenCalled();
});

it('rejects snapshots with unrelated paths or a different initial version', async () => {
  api.listSnapshots.mockResolvedValue([
    { ...snapshot, files: [file, { ...file, path: 'other.ts' }] },
    { ...snapshot, files: [{ ...file, sha256: 'c'.repeat(64) }] },
  ]);
  await act(async () => { render(<UndoEdits {...props} />); });
  expect(api.listSnapshots).toHaveBeenCalledWith('thread');
  expect(screen.queryByRole('button')).toBeNull();
});

it('discards a stage if its actual paths differ from those reviewed', async () => {
  api.stageRevert.mockResolvedValue({ id: 'stage', conversationId: 'thread', snapshotId: 'before', paths: ['other.ts'] });
  await confirmUndo();
  expect(await screen.findByRole('status')).toHaveTextContent('Nothing was undone');
  expect(api.discardRevert).toHaveBeenCalledWith('stage');
  expect(api.commitRevert).not.toHaveBeenCalled();
});
