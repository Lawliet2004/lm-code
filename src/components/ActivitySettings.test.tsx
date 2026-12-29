import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import type { ProviderHub } from '../hooks/useProviderHub';
import { UsageSettings } from './UsageSettings';
import { GitHubSettings } from './GitHubSettings';

vi.mock('../lib/api', () => ({
  api: { usageHistory: vi.fn(), workspaceGitAction: vi.fn() },
  nativeAvailable: true,
  errorMessage: String,
}));

it('updates estimated cost, remembers prices, and measures monthly targets', async () => {
  localStorage.clear();
  vi.mocked(api.usageHistory).mockResolvedValue([
    {
      time: Date.now(),
      provider: 'demo',
      model: 'fixture',
      input: 1000000,
      cached: 500000,
      output: 100000,
      writes: null,
      complete: true,
    },
  ]);
  const page = <UsageSettings providers={[]} hub={{} as ProviderHub} />;
  const first = render(page);
  await screen.findByText(/Cost excludes/);
  fireEvent.click(screen.getByText('Model prices'));
  for (const [name, value] of [
    ['Uncached input', '2'],
    ['Cached input', '0.4'],
    ['Output', '5'],
  ]) {
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  }
  expect(screen.queryByText(/Cost excludes/)).toBeNull();
  first.unmount();
  render(page);
  await screen.findByText('Model prices');
  fireEvent.click(screen.getByText('Limits'));
  expect(screen.getByText('$1.70 used')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Processed tokens'), { target: { value: '2000000' } });
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1100000');
});
it('loads issues from the selected project and filters by label and search', async () => {
  const row = {
    number: 7,
    title: 'Search tools',
    labels: [{ name: 'bug' }],
    updatedAt: '2026-12-18',
    url: 'https://github.com/org/repo/issues/7',
  };
  vi.mocked(api.workspaceGitAction).mockImplementation(async (_root, request) => {
    const search = 'search' in request ? request.search ?? '' : '';
    const all = [row, { ...row, number: 8, title: 'Other', labels: [] }];
    return { issues: search.includes('absent') ? [] : search ? [row] : all } as never;
  });
  render(<GitHubSettings projects={[]} root="/repo" pulls={false} />);
  expect(await screen.findByText('Search tools')).toBeVisible();
  expect(api.workspaceGitAction).toHaveBeenCalledWith('/repo', { action: 'ghIssues' });
  fireEvent.change(screen.getByLabelText('Filter by label'), { target: { value: 'bug' } });
  expect(screen.queryByText('Other')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'absent' } });
  expect(await screen.findByText('Nothing matches')).toBeVisible();
  expect(api.workspaceGitAction).toHaveBeenLastCalledWith('/repo', { action: 'ghIssues', search: 'label:"bug" absent' });
});

it('links pull requests and shows changed lines', async () => {
  vi.mocked(api.workspaceGitAction).mockResolvedValue({
    pullRequests: [
      {
        number: 9,
        title: 'Fix layout',
        labels: [],
        updatedAt: '2026-12-17',
        url: 'https://github.com/org/repo/pull/9',
        additions: 12,
        deletions: 3,
      },
    ],
  });
  render(<GitHubSettings projects={[]} root="/repo" pulls />);
  expect(await screen.findByRole('link')).toHaveAttribute('href', 'https://github.com/org/repo/pull/9');
  expect(screen.getByText('+12')).toHaveClass('diff-added');
  expect(screen.getByText('−3')).toHaveClass('diff-removed');
  expect(api.workspaceGitAction).toHaveBeenCalledWith('/repo', { action: 'ghPullRequests' });
});
