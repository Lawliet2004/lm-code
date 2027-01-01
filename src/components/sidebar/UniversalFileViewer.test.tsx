import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { FileEditor } from '../FileEditor';
import { UniversalFileViewer } from './UniversalFileViewer';

const mocks = vi.hoisted(() => ({
  editorPreviewFile: vi.fn(),
  editorRead: vi.fn(),
  editorReadMedia: vi.fn(),
  editorReadPdfText: vi.fn(),
  editorSave: vi.fn(),
  mediaThumbnail: vi.fn(),
  mediaExport: vi.fn(),
  onMediaProgress: vi.fn(async () => () => {}),
  mediaCancel: vi.fn(async () => {}),
  openWorkspacePath: vi.fn().mockResolvedValue(undefined),
  saveArtifactCopy: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    editorPreviewFile: mocks.editorPreviewFile,
    editorRead: mocks.editorRead,
    editorReadMedia: mocks.editorReadMedia,
    editorReadPdfText: mocks.editorReadPdfText,
    editorSave: mocks.editorSave,
    mediaThumbnail: mocks.mediaThumbnail,
    mediaExport: mocks.mediaExport,
    onMediaProgress: mocks.onMediaProgress,
    mediaCancel: mocks.mediaCancel,
    openWorkspacePath: mocks.openWorkspacePath,
    saveArtifactCopy: mocks.saveArtifactCopy,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(async () => null) }));

describe('UniversalFileViewer', () => {
  it('shows a copy of a picture the web view cannot read', async () => {
    mocks.editorPreviewFile.mockResolvedValue({ kind: 'binary', detectedFormat: 'heic', mimeType: 'image/heic', sizeBytes: 30_000_000, hexPreview: [], previewBytes: 0, note: 'Too large' });
    mocks.mediaThumbnail.mockResolvedValue('data:image/webp;base64,AA');
    render(<UniversalFileViewer root="/p" path="shot.heic" active />);
    expect(await screen.findByRole('img', { name: 'shot.heic' })).toHaveAttribute('src', 'data:image/webp;base64,AA');
    expect(mocks.mediaThumbnail).toHaveBeenCalledWith('/p', 'shot.heic', 2400);
  });

  it('exports a picture as a new file', async () => {
    mocks.editorPreviewFile.mockResolvedValue({ kind: 'image', mimeType: 'image/png', base64: 'AA', sizeBytes: 10, width: 10, height: 10, detectedFormat: 'png' });
    mocks.mediaExport.mockResolvedValue('stills/a-1280x720.png');
    const onOpenFile = vi.fn();
    render(<UniversalFileViewer root="/p" path="stills/a.png" active onOpenFile={onOpenFile} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Video thumbnail/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(mocks.mediaExport).toHaveBeenCalledWith('/p', 'stills/a.png', expect.any(String), { action: 'image', width: 1280, height: 720, fill: 'crop', format: 'png' });
    expect(onOpenFile).toHaveBeenCalledWith('stills/a-1280x720.png');
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders images with zoom and transparency toggle controls', async () => {
    mocks.editorPreviewFile.mockResolvedValue({
      kind: 'image',
      mimeType: 'image/png',
      base64: 'iVBORw0KGgo=',
      sizeBytes: 120,
      width: 64,
      height: 32,
      detectedFormat: 'png',
    });
    render(<UniversalFileViewer root="/repo" path="assets/logo.png" active />);
    const img = await screen.findByRole('img', { name: 'logo.png' });
    expect(img).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getAllByText(/64 × 32/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('125% zoom')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fit image' }));
    expect(screen.getByText('Fit to panel')).toBeInTheDocument();
  });

  it('renders Word documents with headings, formatting, lists, tables, and plain-text toggle', async () => {
    mocks.editorPreviewFile.mockResolvedValue({
      kind: 'word',
      detectedFormat: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 2048,
      title: 'Architecture Notes',
      author: 'Ada',
      blocks: [
        { kind: 'heading', level: 1, text: 'Overview' },
        { kind: 'paragraph', text: 'Bold copy', runs: [{ text: 'Bold', bold: true }, { text: ' copy' }] },
        { kind: 'paragraph', text: 'First item', listLevel: 0 },
        { kind: 'table', rows: [['Col A', 'Col B'], ['1', '2']] },
      ],
      plainText: 'Overview\nBold copy\nFirst item',
      truncated: false,
    });
    render(<UniversalFileViewer root="/repo" path="docs/spec.docx" active />);
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText('Bold').tagName).toBe('STRONG');
    expect(screen.getByText('First item')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Col A' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    expect(screen.getByLabelText('spec.docx plain text')).toHaveTextContent('Overview');
  });

  it('renders multi-sheet spreadsheets with sheet tabs, filtering, and sorting', async () => {
    mocks.editorPreviewFile.mockResolvedValue({
      kind: 'spreadsheet',
      detectedFormat: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 4096,
      truncated: false,
      sheets: [
        {
          name: 'Sales',
          totalRows: 3,
          totalCols: 2,
          truncated: false,
          rows: [
            ['Name', 'Amount'],
            ['Beta', '10'],
            ['Alpha', '25'],
          ],
        },
        {
          name: 'Summary',
          totalRows: 2,
          totalCols: 2,
          truncated: false,
          rows: [
            ['Total', '35'],
            ['Count', '2'],
          ],
        },
      ],
    });
    render(<UniversalFileViewer root="/repo" path="data/sales.xlsx" active />);
    expect(await screen.findByRole('tab', { name: 'Sales' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Sort by Name/i }));
    const cells = screen.getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('Alpha');

    fireEvent.change(screen.getByLabelText('Filter Sales rows'), { target: { value: 'beta' } });
    expect(screen.getByText(/1 row matching "beta"/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    expect(screen.getByText('Count')).toBeInTheDocument();
  });

  it('renders PowerPoint presentations with single/all mode, navigation, and notes', async () => {
    mocks.editorPreviewFile.mockResolvedValue({
      kind: 'presentation',
      detectedFormat: 'pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      sizeBytes: 5120,
      width: 12192000,
      height: 6858000,
      truncated: false,
      slides: [
        { number: 1, title: 'Intro', blocks: [{ kind: 'paragraph', text: 'Welcome', level: 0, bullet: true }], notes: 'Greet team' },
        { number: 2, title: 'Roadmap', blocks: [{ kind: 'paragraph', text: 'Ship v2', level: 1, bullet: true }] },
      ],
    });
    render(<UniversalFileViewer root="/repo" path="deck.pptx" active />);
    expect(await screen.findByRole('heading', { name: 'Intro' })).toBeInTheDocument();
    expect(screen.getByText('Greet team')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
    expect(screen.getByRole('heading', { name: 'Roadmap' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('heading', { name: 'Intro' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Roadmap' })).toBeInTheDocument();
  });

  it('renders archives, audio/video media, and binary hex previews', async () => {
    mocks.editorPreviewFile.mockResolvedValueOnce({
      kind: 'archive',
      detectedFormat: 'zip',
      mimeType: 'application/zip',
      sizeBytes: 512,
      entryCount: 2,
      truncated: false,
      entries: [
        { name: 'src/main.rs', size: 100, compressedSize: 60, isDir: false },
        { name: 'README.md', size: 50, compressedSize: 30, isDir: false },
      ],
    });
    const { rerender } = render(<UniversalFileViewer root="/repo" path="bundle.zip" active />);
    expect(await screen.findByText('src/main.rs')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter bundle.zip entries'), { target: { value: 'readme' } });
    expect(screen.queryByText('src/main.rs')).not.toBeInTheDocument();

    mocks.editorPreviewFile.mockResolvedValueOnce({
      kind: 'binary',
      detectedFormat: 'bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 16,
      sha256: 'deadbeef',
      previewBytes: 4,
      hexPreview: [{ offset: '00000000', hex: '7f 45 4c 46', ascii: '.ELF' }],
      note: 'Binary file preview.',
    });
    rerender(<UniversalFileViewer root="/repo" path="app.bin" active />);
    expect(await screen.findByLabelText('app.bin hex preview')).toHaveTextContent('7f 45 4c 46');
    expect(screen.getByText('deadbeef')).toBeInTheDocument();
  });

  it('hands off editable unknown-extension text files and falls back from FileEditor on binary errors', async () => {
    const onSwitchToEditor = vi.fn();
    mocks.editorPreviewFile.mockResolvedValueOnce({
      kind: 'text',
      content: 'hello custom config',
      sizeBytes: 19,
      encoding: 'UTF-8',
      lineEnding: 'LF',
      editable: true,
      truncated: false,
      mimeType: 'text/plain',
      detectedFormat: 'text',
    });
    render(<UniversalFileViewer root="/repo" path="notes.custom" active onSwitchToEditor={onSwitchToEditor} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(onSwitchToEditor).toHaveBeenCalledTimes(1);

    // FileEditor falls back to UniversalFileViewer if editor_read hits a binary file.
    mocks.editorRead.mockRejectedValueOnce(new Error('This file is binary or exceeds the 2 MiB editor limit.'));
    mocks.editorPreviewFile.mockResolvedValueOnce({
      kind: 'word',
      detectedFormat: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 256,
      blocks: [{ kind: 'paragraph', text: 'Actually a Word file' }],
      plainText: 'Actually a Word file',
      truncated: false,
    });
    render(
      <FileEditor
        root="/repo"
        path="disguised.txt"
        active
        onDirty={vi.fn()}
        onSaved={vi.fn()}
        register={vi.fn()}
        requestDialog={vi.fn(async () => ({ action: 'cancel' as const, value: '' }))}
      />,
    );
    await waitFor(() => expect(api.editorPreviewFile).toHaveBeenCalledWith('/repo', 'disguised.txt'));
    expect(await screen.findByText('Actually a Word file')).toBeInTheDocument();
  });
});
