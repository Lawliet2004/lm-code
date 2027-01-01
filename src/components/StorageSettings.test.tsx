import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import StorageSettings from './StorageSettings';
import { getSettingsTabs } from '../settings/registry';

const api = vi.hoisted(() => ({
  storageUsage: vi.fn(), saveArtifactRetention: vi.fn(), cleanSnapshots: vi.fn(), saveSnapshotRetention: vi.fn(), retrySnapshotCleanup: vi.fn(), clearSearchCache: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)) }));

let keep = 32;
beforeEach(() => {
  vi.resetAllMocks();
  keep = 32;
  api.saveSnapshotRetention.mockImplementation(async (next: number) => { keep = next; });
  api.storageUsage.mockImplementation(async (limit?: number) => ({
    keep, pending: 1, artifactLimitMib: 256,
    conversations: [
      { id: 'small', title: 'Notes', messages: 1024, artifacts: 2048, snapshots: 1024, count: 3, removable: (limit ?? keep) === 1 ? ['a', 'b'] : [] },
      { id: 'large', title: 'Big one', messages: 1024, artifacts: 100 * 1_048_576, snapshots: 0, count: 0, removable: [] },
    ],
  }));
});
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string, option: string) => {
  await user.click(await screen.findByRole('combobox', { name }));
  await user.click(screen.getByRole('option', { name: option }));
};

it('shows the largest threads first and what takes the space', async () => {
  expect(getSettingsTabs('maintenance').some(tab => tab.page === 'storage')).toBe(true);
  render(<StorageSettings />);
  const total = within(await screen.findByRole('region', { name: 'Total' }));
  expect(total.getByText('100.0 MB', { selector: 'p strong' })).toBeInTheDocument();
  expect(total.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Messages 2.0 KB', 'Tool output 100.0 MB', 'File versions 1.0 KB']);
  expect(screen.getAllByRole('group').map(row => row.getAttribute('aria-label'))).toEqual(['Big one', 'Notes']);
});

it('removes old versions only after a yes, and only the ones that were shown', async () => {
  const user = userEvent.setup();
  api.cleanSnapshots.mockResolvedValue(2);
  render(<StorageSettings />);
  await pick(user, 'File versions per thread', 'The newest one');
  expect(await screen.findByText(/2 older versions go/)).toBeInTheDocument();
  expect(api.saveSnapshotRetention).not.toHaveBeenCalled();
  await user.click(await screen.findByRole('button', { name: 'Remove 2 old versions' }));
  expect(api.cleanSnapshots).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Remove for good' }));
  expect(api.cleanSnapshots).toHaveBeenCalledWith('small', 1, ['a', 'b']);
  expect(await screen.findByText('Removed 2 old versions from Notes.')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Use this limit' }));
  expect(api.saveSnapshotRetention).toHaveBeenCalledExactlyOnceWith(1);
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Confirm the new limit' })).toBeNull());
});

it('asks before a smaller limit for tool output, and saves a larger one at once', async () => {
  const user = userEvent.setup();
  render(<StorageSettings />);
  await pick(user, 'Tool output per thread', '64 MB');
  expect(screen.getByText(/1 thread holds more than that/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(api.saveArtifactRetention).not.toHaveBeenCalled();
  await pick(user, 'Tool output per thread', '64 MB');
  await user.click(screen.getByRole('button', { name: 'Use this limit' }));
  await waitFor(() => expect(api.saveArtifactRetention).toHaveBeenCalledExactlyOnceWith(64));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Tool output per thread' })).toBeEnabled());
  await pick(user, 'Tool output per thread', '1 GB');
  await waitFor(() => expect(api.saveArtifactRetention).toHaveBeenLastCalledWith(1024));
});

it('stops after a failure until the sizes are read again', async () => {
  const user = userEvent.setup();
  api.retrySnapshotCleanup.mockRejectedValueOnce(new Error('The versions changed.')).mockResolvedValue(0);
  render(<StorageSettings />);
  const row = () => screen.getByText('Files that could not be removed').closest<HTMLElement>('.preference-row')!;
  await screen.findByText('Files that could not be removed');
  await user.click(within(row()).getByRole('button', { name: 'Try again' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('The versions changed.');
  expect(within(row()).getByRole('button', { name: 'Try again' })).toBeDisabled();
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(within(row()).getByRole('button', { name: 'Try again' })).toBeEnabled());
  await user.click(within(row()).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('All of them are gone.')).toBeInTheDocument();
});
