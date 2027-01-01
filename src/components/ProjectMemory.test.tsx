import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { api, type FactRecord, type NoteFolder } from '../lib/api';
import type { Message } from '../lib/types';
import { MemorySettings } from './MemorySettings';
import { NoteFolders } from './NoteFolders';
import { SaveToMemory } from './SaveToMemory';
import { SearchSharing } from './SearchSharing';

vi.mock('../lib/api', () => ({
  errorMessage: String,
  nativeAvailable: true,
  api: {
    memoryFactsPage: vi.fn(), memorySummaries: vi.fn(), memoryUpdateFact: vi.fn(), memoryUpdateSummary: vi.fn(),
    memorySaveSummary: vi.fn(), teachFact: vi.fn(), forgetFact: vi.fn(),
    retrievalFolders: vi.fn(), retrievalPickFolder: vi.fn(), retrievalFolderAction: vi.fn(), retrievalDisconnectFolder: vi.fn(),
    retrievalSearchNotes: vi.fn(), retrievalReadNote: vi.fn(), retrievalOpenNote: vi.fn(), retrievalExportNote: vi.fn(),
    retrievalSharing: vi.fn(), retrievalConfigure: vi.fn(), retrievalRecallPreview: vi.fn(),
  },
}));

const fact = (id: string, change: Partial<FactRecord> = {}): FactRecord => ({
  id, scope: '/project', fact: `Fact ${id}`, origin: 'ui', createdAt: 0, updatedAt: 0,
  pinned: false, state: 'active', version: 1, source: null, supersededBy: null, ...change,
});
const folder = (change: Partial<NoteFolder> = {}): NoteFolder => ({
  id: 'f1', path: '/home/me/Vault', label: 'Vault', exclude: [], paused: false, exports: false,
  progress: { stage: 'ready', notice: '', watching: true, bytes: 10, stats: { files: 3, total: 3, skipped: 0, chunks: 5, partial: false } },
  ...change,
});
const none = { code: false, facts: false, summaries: false, notes: false };

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  vi.mocked(api.memoryFactsPage).mockResolvedValue({ facts: [fact('a'), fact('b', { state: 'superseded' })], total: 45 });
  vi.mocked(api.memorySummaries).mockResolvedValue([]);
  vi.mocked(api.retrievalFolders).mockResolvedValue([]);
});

it('replaces a decision without losing the old one and pages through facts', async () => {
  const user = userEvent.setup();
  render(<MemorySettings root="/project" disabled={false} nativeAvailable />);
  await user.click(await screen.findByRole('button', { name: 'Replace' }));
  const text = screen.getByLabelText(/New decision/);
  await user.clear(text);
  await user.type(text, 'Use pnpm');
  await user.click(screen.getByRole('button', { name: 'Replace fact' }));
  expect(api.memoryUpdateFact).toHaveBeenCalledWith('a', 'supersede', 'Use pnpm');
  expect(screen.getByText(/Replaced/)).toBeVisible();
  // A replaced fact offers no way back into use.
  expect(screen.getAllByRole('button', { name: /^(Pin|Unpin) fact/ })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Older' }));
  await waitFor(() => expect(api.memoryFactsPage).toHaveBeenLastCalledWith('/project', '', false, 20));
});

it('keeps an edit open when saving it fails', async () => {
  const user = userEvent.setup();
  vi.mocked(api.memoryUpdateFact).mockRejectedValue('Disk full');
  render(<MemorySettings root="/project" disabled={false} nativeAvailable />);
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Disk full');
  expect(screen.getByLabelText('Correct this fact')).toHaveValue('Fact a');
});

it('writes a note only after its preview is confirmed', async () => {
  const user = userEvent.setup();
  vi.mocked(api.retrievalFolders).mockResolvedValue([folder(), folder({ id: 'f2', label: 'Decisions', exports: true })]);
  vi.mocked(api.retrievalExportNote).mockResolvedValue({ file: 'Fact a.md', content: '# Fact a' });
  render(<MemorySettings root="/project" disabled={false} nativeAvailable />);
  await user.click(await screen.findByRole('button', { name: 'Export' }));
  // Only folders that allow exports are offered.
  await user.click(screen.getByRole('combobox', { name: 'Folder' }));
  expect(screen.getAllByRole('option')).toHaveLength(1);
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Preview note' }));
  expect(await screen.findByText('# Fact a')).toBeVisible();
  expect(api.retrievalExportNote).toHaveBeenLastCalledWith('/project', 'f2', 'a', 'Fact a');
  await user.click(screen.getByRole('button', { name: 'Create note' }));
  expect(api.retrievalExportNote).toHaveBeenLastCalledWith('/project', 'f2', 'a', 'Fact a', 'Fact a.md');
});

it('saves the edited excerpt with its source message', async () => {
  const user = userEvent.setup();
  const message = { id: 'm1', conversationId: 'c1', role: 'assistant', content: 'Long answer', reasoning: 'private', status: 'complete', createdAt: 0 } as Message;
  render(<SaveToMemory message={message} />);
  await user.click(screen.getByRole('button', { name: 'Save to project memory' }));
  const body = screen.getByLabelText('Summary');
  expect(body).toHaveValue('Long answer');
  await user.clear(body);
  await user.type(body, 'We chose SQLite');
  await user.type(screen.getByLabelText('Title'), 'Storage');
  await user.type(screen.getByLabelText(/Files or symbols/), 'store.rs, Store');
  expect(api.memorySaveSummary).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(api.memorySaveSummary).toHaveBeenCalledWith('c1', 'Storage', 'We chose SQLite', ['m1'], ['store.rs', 'Store']);
});

it('connects folders by picker, reads a note and confirms before disconnecting', async () => {
  const user = userEvent.setup();
  vi.mocked(api.retrievalFolders).mockResolvedValue([folder()]);
  vi.mocked(api.retrievalSearchNotes).mockResolvedValue([{
    folder: 'f1', label: 'Vault', path: 'Plan.md', heading: 'Plan › Why', line: 3, last: 9, excerpt: 'Because', source: 'both',
    links: [{ label: 'the other', path: 'Other.md' }], partial: false, lexical: false,
  }]);
  vi.mocked(api.retrievalReadNote).mockResolvedValue({ path: 'Plan.md', label: 'Vault', text: '<b>Because</b>', links: [] });
  render(<NoteFolders root="/project" />);
  await user.type(await screen.findByLabelText('Search notes'), 'why');
  expect(api.retrievalSearchNotes).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByText(/Plan.md · 3–9/));
  // Note text is shown as text. It never becomes markup.
  expect(await screen.findByText('<b>Because</b>')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open in Obsidian' }));
  expect(api.retrievalOpenNote).toHaveBeenCalledWith('/project', 'f1', 'Plan.md', true);
  await user.click(screen.getByRole('button', { name: 'Disconnect' }));
  expect(api.retrievalDisconnectFolder).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(api.retrievalDisconnectFolder).toHaveBeenCalledWith('/project', 'f1');
});

it('shares nothing until one choice is made for one provider', async () => {
  const user = userEvent.setup();
  vi.mocked(api.retrievalSharing).mockResolvedValue([
    { id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:1', local: true, shares: none },
    { id: 'cloud', name: 'Cloud', baseUrl: 'https://api.example', local: false, shares: none },
  ]);
  render(<SearchSharing root="/project" />);
  await user.click(await screen.findByRole('combobox', { name: 'Provider' }));
  await user.click(screen.getByRole('option', { name: 'Cloud' }));
  expect(screen.getByText(/Excerpts leave this device/)).toBeVisible();
  screen.getAllByRole('switch').forEach(box => expect(box).not.toBeChecked());
  await user.click(screen.getByRole('switch', { name: 'Notes' }));
  expect(api.retrievalConfigure).toHaveBeenCalledExactlyOnceWith('/project', 'cloud', { ...none, notes: true });
});
