import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import StorageSettings from './StorageSettings';
import { getSettingsTabs } from '../settings/registry';

const api = vi.hoisted(() => ({
  storageUsage: vi.fn(), saveArtifactRetention: vi.fn(), cleanSnapshots: vi.fn(), saveSnapshotRetention: vi.fn(), retrySnapshotCleanup: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, errorMessage: (error: unknown) => String(error) }));

beforeEach(() => {
  vi.resetAllMocks();
  api.storageUsage.mockImplementation(async (limit?: number) => ({
    keep: 32, pending: 1, artifactLimitMib: 256,
    conversations: [{ id: 'chat', title: 'Notes', messages: 1024, artifacts: 2048, snapshots: 1024,
      count: 3, removable: limit === 1 ? ['a', 'b'] : [] }],
  }));
});

it('previews only after a change and requires confirmation with the reviewed checkpoint ids', async () => {
  expect(getSettingsTabs('maintenance').some(tab => tab.page === 'storage')).toBe(true);
  api.cleanSnapshots.mockResolvedValue(2);
  render(<StorageSettings />);
  expect(await screen.findByText('Threads · 4.0 KB')).toBeInTheDocument();
  expect(screen.queryByText('Review 2')).toBeNull();
  fireEvent.change(screen.getByLabelText('Keep newest per thread'), { target: { value: '1' } });
  fireEvent.click(await screen.findByText('Review 2'));
  fireEvent.click(screen.getByText('Cancel'));
  expect(api.cleanSnapshots).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Review 2'));
  fireEvent.click(screen.getByText('Confirm removal'));
  expect(api.cleanSnapshots).toHaveBeenCalledWith('chat', 1, ['a', 'b']);
  expect(api.saveSnapshotRetention).not.toHaveBeenCalled();
  expect(await screen.findByText('Removed 2 checkpoints from Notes.')).toBeInTheDocument();
});

it('requires a fresh preview after a stale cleanup and retries pending files separately', async () => {
  api.cleanSnapshots.mockRejectedValue(new Error('Checkpoints changed.'));
  api.retrySnapshotCleanup.mockResolvedValueOnce(0);
  render(<StorageSettings />);
  fireEvent.change(await screen.findByLabelText('Keep newest per thread'), { target: { value: '1' } });
  fireEvent.click(await screen.findByText('Review 2'));
  fireEvent.click(screen.getByText('Confirm removal'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Checkpoints changed.');
  expect(screen.getByText('Review 2')).toBeDisabled();
  fireEvent.click(screen.getByText('Reload preview'));
  await waitFor(() => expect(screen.getByText('Retry cleanup')).toBeEnabled());
  fireEvent.click(screen.getByText('Retry cleanup'));
  expect(await screen.findByText('File cleanup complete.')).toBeVisible();
  expect(api.cleanSnapshots).toHaveBeenCalledTimes(1);
});

it('saves the future retention limit without a cleanup and filters conversation names', async () => {
  render(<StorageSettings />);
  fireEvent.change(await screen.findByLabelText('Keep newest per thread'), { target: { value: '64' } });
  await waitFor(() => expect(screen.getByText('Save limit')).toBeEnabled());
  fireEvent.click(screen.getByText('Save limit'));
  expect(api.saveSnapshotRetention).toHaveBeenCalledWith(64);
  expect(await screen.findByText('Checkpoint limit saved.')).toBeVisible();
  expect(api.cleanSnapshots).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'other' } });
  expect(screen.queryByText('Notes')).toBeNull();
});

it('saves tool retention only on explicit confirmation independently of checkpoints', async () => {
  render(<StorageSettings />);
  const limit = await screen.findByLabelText('Tool artifacts per thread');
  expect(limit).toHaveValue('256');
  fireEvent.change(limit, { target: { value: '64' } });
  expect(api.saveArtifactRetention).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Save artifact limit'));
  expect(await screen.findByText('Artifact limit saved.')).toBeVisible();
  expect(api.saveArtifactRetention).toHaveBeenCalledExactlyOnceWith(64);
  expect(api.saveSnapshotRetention).not.toHaveBeenCalled();
});
