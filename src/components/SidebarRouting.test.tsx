import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarRouterProvider, type SidebarRouter } from '../lib/sidebarContext';
import { api } from '../lib/api';
import { MarkdownView } from './MarkdownView';
import { SourceList } from './AnswerSources';
import { GitHubSettings } from './GitHubSettings';
import { ExecutionArtifacts } from './ExecutionArtifacts';
import { FileResult } from './FileResult';
import { DocumentSidebarViewer } from './DocumentSidebarViewer';
import { PdfSidebarViewer } from './PdfSidebarViewer';

const mocks = vi.hoisted(() => ({
  previewExecutionArtifact: vi.fn(),
  workspaceGitAction: vi.fn(),
  editorReadMedia: vi.fn(),
  editorReadPdfText: vi.fn(),
  saveArtifactCopy: vi.fn(),
  openWorkspacePath: vi.fn(),
  registerHtmlPreview: vi.fn().mockResolvedValue({
    id: '44444444-4444-4444-8444-444444444444',
    url: 'lmcode-preview://localhost/44444444-4444-4444-8444-444444444444',
  }),
  releaseHtmlPreview: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    previewExecutionArtifact: mocks.previewExecutionArtifact,
    workspaceGitAction: mocks.workspaceGitAction,
    editorReadMedia: mocks.editorReadMedia,
    editorReadPdfText: mocks.editorReadPdfText,
    saveArtifactCopy: mocks.saveArtifactCopy,
    openWorkspacePath: mocks.openWorkspacePath,
    registerHtmlPreview: mocks.registerHtmlPreview,
    releaseHtmlPreview: mocks.releaseHtmlPreview,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(async () => null) }));

function makeRouter(overrides: Partial<SidebarRouter> = {}): SidebarRouter {
  return {
    openFile: vi.fn(),
    openLink: vi.fn(),
    openDocument: vi.fn(),
    openImage: vi.fn(),
    openWorkspaceImage: vi.fn(),
    openReview: vi.fn(),
    workspacePath: '/repo',
    ...overrides,
  };
}

describe('right sidebar routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes external browser, PR, issue links, and user code blocks to the right sidebar while images stay in preview', () => {
    const router = makeRouter();
    render(
      <SidebarRouterProvider value={router}>
        <MarkdownView
          content={[
            '[PR #12](https://github.com/org/repo/pull/12)',
            '[Issue #7](https://github.com/org/repo/issues/7)',
            '[Docs](https://example.org/docs)',
            '![Logo](https://example.org/logo.png)',
            '',
            '```yaml',
            'service: api',
            '```',
          ].join('\n')}
        />
      </SidebarRouterProvider>,
    );

    fireEvent.click(screen.getByRole('link', { name: 'PR #12' }));
    expect(router.openLink).toHaveBeenLastCalledWith('https://github.com/org/repo/pull/12', { title: 'PR #12', linkKind: 'pr' });

    fireEvent.click(screen.getByRole('link', { name: 'Issue #7' }));
    expect(router.openLink).toHaveBeenLastCalledWith('https://github.com/org/repo/issues/7', { title: 'Issue #7', linkKind: 'issue' });

    fireEvent.click(screen.getByRole('link', { name: 'Docs' }));
    expect(router.openLink).toHaveBeenLastCalledWith('https://example.org/docs', { title: 'example.org', linkKind: 'browser' });

    // Modifier clicks preserve standard external link behavior.
    fireEvent.click(screen.getByRole('link', { name: 'Docs' }), { ctrlKey: true });
    expect(router.openLink).toHaveBeenCalledTimes(3);

    // Code block exposes an Open in sidebar button.
    fireEvent.click(screen.getByRole('button', { name: 'Open in sidebar' }));
    expect(router.openDocument).toHaveBeenCalledWith({
      kind: 'document',
      title: 'yaml snippet',
      content: 'service: api',
      language: 'yaml',
    });

    // Images continue opening the preview dialog, not the right sidebar.
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge Logo' }));
    expect(document.querySelector('.image-lightbox-stage')).toBeInTheDocument();
  });

  it('routes AnswerSources and GitHubSettings PR/issue clicks to the right sidebar', async () => {
    const router = makeRouter();
    mocks.workspaceGitAction.mockResolvedValue({
      pullRequests: [
        {
          number: 9,
          title: 'Add sidebar PDF viewer',
          labels: [],
          updatedAt: '2026-12-18',
          url: 'https://github.com/org/repo/pull/9',
          additions: 10,
          deletions: 2,
        },
      ],
    });

    render(
      <SidebarRouterProvider value={router}>
        <SourceList sources={[{ url: 'https://example.org/article', title: 'Article', ids: ['1'] }]} />
        <GitHubSettings projects={[]} root="/repo" pulls />
      </SidebarRouterProvider>,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Article' }));
    expect(router.openLink).toHaveBeenLastCalledWith('https://example.org/article', { title: 'example.org', linkKind: 'browser' });

    const prLink = await screen.findByRole('link', { name: /Add sidebar PDF viewer/ });
    fireEvent.click(prLink);
    expect(router.openLink).toHaveBeenLastCalledWith('https://github.com/org/repo/pull/9', { title: 'PR #9', linkKind: 'pr' });
  });

  it('routes execution artifacts to image preview for images and right sidebar for PDFs and code', async () => {
    const router = makeRouter();
    const sha = 'a'.repeat(64);
    mocks.previewExecutionArtifact
      .mockResolvedValueOnce({ content: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' })
      .mockResolvedValueOnce({ content: 'data:application/pdf;base64,JVBERi0xLjQK', mimeType: 'application/pdf' })
      .mockResolvedValueOnce({ content: '{"ok":true}', mimeType: 'application/json' });

    render(
      <SidebarRouterProvider value={router}>
        <ExecutionArtifacts
          result={{
            workspace: '/repo',
            artifacts: [
              { path: 'chart.png', sha256: sha, bytes: 120 },
              { path: 'report.pdf', sha256: sha, bytes: 240 },
              { path: 'data.json', sha256: sha, bytes: 11 },
            ],
          }}
        />
      </SidebarRouterProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Preview chart.png' }));
    await waitFor(() => expect(router.openImage).toHaveBeenCalledWith({
      src: 'data:image/png;base64,iVBORw0KGgo=',
      alt: 'chart.png',
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Preview report.pdf' }));
    await waitFor(() => expect(router.openDocument).toHaveBeenCalledWith({
      kind: 'pdf',
      title: 'report.pdf',
      mediaUrl: 'data:application/pdf;base64,JVBERi0xLjQK',
      path: 'report.pdf',
      mimeType: 'application/pdf',
      bytes: 240,
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Preview data.json' }));
    await waitFor(() => expect(router.openDocument).toHaveBeenCalledWith({
      kind: 'document',
      title: 'data.json',
      content: '{"ok":true}',
      path: 'data.json',
      mimeType: 'application/json',
      bytes: 11,
    }));
  });

  it('adds a right-sidebar open trigger on FileResult rows', () => {
    const router = makeRouter();
    render(
      <SidebarRouterProvider value={router}>
        <FileResult path="src/main.ts" content="const x = 1;" raw={{}} />
      </SidebarRouterProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open src/main.ts in right sidebar' }));
    expect(router.openFile).toHaveBeenCalledWith('src/main.ts');
  });

  it('formats minified JSON and toggles Markdown Preview/Source in DocumentSidebarViewer', () => {
    render(
      <>
        <DocumentSidebarViewer
          active
          doc={{ kind: 'document', title: 'payload.json', path: 'payload.json', content: '{"a":1,"b":2}', language: 'json' }}
        />
        <DocumentSidebarViewer
          active
          doc={{ kind: 'document', title: 'README.md', path: 'README.md', content: '# Hello\n\nWorld', language: 'markdown' }}
        />
      </>,
    );
    expect(screen.getByLabelText('json source').textContent).toContain('\n  "a": 1,');
    expect(screen.getByRole('heading', { name: 'Hello' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(screen.getByLabelText('markdown source')).toHaveTextContent('# Hello');
  });

  it('previews HTML documents with isolated scripts and keeps SVG static in DocumentSidebarViewer', async () => {
    render(
      <>
        <DocumentSidebarViewer
          active
          doc={{ kind: 'document', title: 'snake.html', path: 'snake.html', content: '<script>1</script>', language: 'html' }}
        />
        <DocumentSidebarViewer
          active
          doc={{ kind: 'document', title: 'diagram.svg', path: 'diagram.svg', content: '<svg><script>1</script></svg>', language: 'svg' }}
        />
      </>,
    );
    let htmlFrame: HTMLIFrameElement | null = null;
    await waitFor(() => {
      htmlFrame = document.querySelector('iframe[title="snake.html"]');
      expect(htmlFrame).not.toBeNull();
    });
    expect(htmlFrame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(htmlFrame).toHaveAttribute('src', 'lmcode-preview://localhost/44444444-4444-4444-8444-444444444444');
    const svgFrame = document.querySelector('iframe[title="diagram.svg"]');
    expect(svgFrame).not.toBeNull();
    expect(svgFrame).toHaveAttribute('sandbox', '');
    expect(svgFrame).toHaveAttribute('srcdoc');
  });

  it('loads workspace PDFs and switches to extracted text mode in PdfSidebarViewer', async () => {
    mocks.editorReadMedia.mockResolvedValue({
      mimeType: 'application/pdf',
      base64: btoa('%PDF-1.4\n'),
      sizeBytes: 9,
      sha256: 'abc',
      totalPages: 1,
      encrypted: false,
    });
    mocks.editorReadPdfText.mockResolvedValue({
      pages: [{ page: 1, chars: 11, text: 'Hello PDF!' }],
      totalPages: 1,
      returnedPages: [1, 1],
      truncated: false,
      extraction: 'text-layer only',
    });

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock-pdf');
    URL.revokeObjectURL = vi.fn();
    try {
      render(<PdfSidebarViewer active title="guide.pdf" root="/repo" path="docs/guide.pdf" />);
      expect(await screen.findByTitle('guide.pdf')).toHaveAttribute('src', 'blob:mock-pdf');
      expect(api.editorReadMedia).toHaveBeenCalledWith('/repo', 'docs/guide.pdf');
      fireEvent.click(screen.getByRole('button', { name: 'Text' }));
      expect(await screen.findByText('Hello PDF!')).toBeInTheDocument();
      expect(api.editorReadPdfText).toHaveBeenCalledWith('/repo', 'docs/guide.pdf', 1, 4);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
