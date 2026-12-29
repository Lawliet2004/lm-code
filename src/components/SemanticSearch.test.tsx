import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { SearchSettings, SemanticSearch } from './SemanticSearch';

vi.mock('../lib/api', () => ({
  errorMessage: String,
  api: {
    retrievalStatus: vi.fn(),
    retrievalModel: vi.fn().mockResolvedValue(undefined),
    retrievalIndexAction: vi.fn().mockResolvedValue(undefined),
    retrievalSearch: vi.fn(),
  },
}));

const ready = {
  supported: true, installed: true, installing: false, downloaded: 0, bytes: 1024, offline: false,
  options: { folder: '', exclude: [], markdown: false },
  progress: { stage: 'ready', notice: '', watching: true, stats: { total: 1, files: 1, skipped: 0, chunks: 2, partial: false } },
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.retrievalStatus).mockResolvedValue(ready);
});

it('keeps local model installation and scanning independent and supports offline import', async () => {
  const user = userEvent.setup();
  vi.mocked(api.retrievalStatus).mockResolvedValue({ ...ready, installed: false, offline: true, options: null });
  render(<SearchSettings root="/project" />);
  await user.click(screen.getByRole('button', { name: /Search code by meaning/ }));
  expect(await screen.findByRole('button', { name: /Download/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Import folder' }));
  expect(api.retrievalModel).toHaveBeenCalledWith('import');
  expect(api.retrievalIndexAction).not.toHaveBeenCalled();
});

it('enables only the selected root, with exclusions and optional Markdown', async () => {
  const user = userEvent.setup();
  vi.mocked(api.retrievalStatus).mockResolvedValue({ ...ready, options: null });
  render(<SearchSettings root="/project" />);
  await user.click(screen.getByRole('button', { name: /Search code by meaning/ }));
  await user.type(await screen.findByLabelText(/Folder relative/), 'src');
  await user.type(screen.getByLabelText(/Exclude files/), 'src/temp{Enter}src/private');
  await user.click(screen.getByLabelText(/Include Markdown/));
  await user.click(screen.getByText('Enable local index'));
  expect(api.retrievalIndexAction).toHaveBeenCalledWith('/project', 'enable', { folder: 'src', exclude: ['src/temp', 'src/private'], markdown: true });
});

it('confirms before removing project data', async () => {
  const user = userEvent.setup();
  render(<SearchSettings root="/project" />);
  await user.click(screen.getByRole('button', { name: /Search code by meaning/ }));
  await user.click(await screen.findByText('Disable and clear'));
  expect(api.retrievalIndexAction).not.toHaveBeenCalled();
  await user.click(screen.getByText('Confirm removal'));
  expect(api.retrievalIndexAction).toHaveBeenCalledWith('/project', 'clear');
});

it('uses explicit queries, shows fallback status and navigates to the live line', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  vi.mocked(api.retrievalSearch).mockResolvedValue({
    lexical: true, partial: true,
    hits: [{ path: 'lib.rs', line: 18, last: 22, source: 'text', symbol: 'fn reset()', excerpt: 'reset' }],
  });
  render(<SemanticSearch root="/one" onOpen={open} />);
  await user.click(screen.getByRole('button', { name: 'Search by meaning' }));
  const input = await screen.findByLabelText('Describe code to find');
  await user.type(input, 'reset');
  expect(api.retrievalSearch).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByText(/lib.rs/));
  expect(open).toHaveBeenCalledWith('lib.rs', 18);
  expect(screen.getByText(/Keyword results/)).toBeVisible();
  expect(screen.getByText(/Partial results/)).toBeVisible();
  await user.clear(input);
  await waitFor(() => expect(screen.queryByText(/lib.rs/)).toBeNull());
});
