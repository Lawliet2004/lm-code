import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildHtmlPreviewDoc, HtmlPreviewFrame } from './HtmlPreviewFrame';

const mocks = vi.hoisted(() => ({
  nativeAvailable: true,
  registerHtmlPreview: vi.fn(),
  releaseHtmlPreview: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  get nativeAvailable() {
    return mocks.nativeAvailable;
  },
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    registerHtmlPreview: mocks.registerHtmlPreview,
    releaseHtmlPreview: mocks.releaseHtmlPreview,
  },
}));

describe('HtmlPreviewFrame', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.nativeAvailable = true;
    mocks.registerHtmlPreview.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      url: 'lmcode-preview://localhost/11111111-1111-4111-8111-111111111111',
    });
    mocks.releaseHtmlPreview.mockResolvedValue(undefined);
  });

  it('injects theme styles and storage shim without corrupting header tags or doctype', () => {
    const withHead = buildHtmlPreviewDoc('<!doctype html><html><head><title>Snake</title></head><body><canvas></canvas></body></html>', { storageShim: true });
    expect(withHead.startsWith('<!doctype html>')).toBe(true);
    expect(withHead.indexOf('<style>')).toBeGreaterThan(withHead.indexOf('<head>'));
    expect(withHead.indexOf('<script>')).toBeLessThan(withHead.indexOf('</head>'));

    const headerOnly = buildHtmlPreviewDoc('<header><h1>Demo</h1></header>', { storageShim: false });
    expect(headerOnly.startsWith('<style>')).toBe(true);
    expect(headerOnly.endsWith('<header><h1>Demo</h1></header>')).toBe(true);
    expect(headerOnly).not.toContain('<script>');

    const doctypeNoHead = buildHtmlPreviewDoc('<!doctype html><body>Hi</body>', { storageShim: true });
    expect(doctypeNoHead.startsWith('<!doctype html><style>')).toBe(true);
  });

  it('registers HTML previews on the isolated protocol and releases them on unmount', async () => {
    const { unmount } = render(<HtmlPreviewFrame code="<!doctype html><html><head></head><body>Snake</body></html>" title="snake.html" />);
    const frame = await screen.findByTitle('snake.html');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('src', 'lmcode-preview://localhost/11111111-1111-4111-8111-111111111111');
    expect(frame).not.toHaveAttribute('srcdoc');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(screen.getByText(/Scripts run isolated with no app or network access/i)).toBeInTheDocument();
    expect(mocks.registerHtmlPreview).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.releaseHtmlPreview).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
  });

  it('releases stale preview handles if unmounted before registration resolves', async () => {
    let finish!: (value: { id: string; url: string }) => void;
    mocks.registerHtmlPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));

    const { unmount } = render(<HtmlPreviewFrame code="<p>late</p>" title="late.html" />);
    unmount();
    finish({ id: '22222222-2222-4222-8222-222222222222', url: 'lmcode-preview://localhost/22222222-2222-4222-8222-222222222222' });

    await waitFor(() => {
      expect(mocks.releaseHtmlPreview).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222');
    });
  });

  it('keeps SVG previews static without registering a script-enabled preview', () => {
    render(<HtmlPreviewFrame code="<svg><script>alert(1)</script></svg>" title="icon.svg" allowScripts={false} />);
    const frame = screen.getByTitle('icon.svg');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame).toHaveAttribute('srcdoc');
    expect(frame).not.toHaveAttribute('src');
    expect(mocks.registerHtmlPreview).not.toHaveBeenCalled();
    expect(screen.getByText('Scripts are disabled in SVG preview.')).toBeInTheDocument();
  });

  it('falls back to sandboxed srcDoc when running outside Tauri', () => {
    mocks.nativeAvailable = false;
    render(<HtmlPreviewFrame code="<script>1</script>" title="game.html" />);
    const frame = screen.getByTitle('game.html');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame).toHaveAttribute('srcdoc');
    expect(mocks.registerHtmlPreview).not.toHaveBeenCalled();
  });

  it('reports registration failures clearly', async () => {
    mocks.registerHtmlPreview.mockRejectedValueOnce(new Error('HTML preview exceeds the 8 MB limit.'));
    render(<HtmlPreviewFrame code="<p>big</p>" title="big.html" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('HTML preview exceeds the 8 MB limit.');
  });

  it('provides a working in-memory localStorage fallback when storage access throws SecurityError', () => {
    const doc = buildHtmlPreviewDoc('<head></head>', { storageShim: true });
    const match = /<script>([\s\S]*?)<\/script>/.exec(doc);
    expect(match).not.toBeNull();
    const fakeWindow: Record<string, unknown> = {};
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(fakeWindow, name, {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });
    }
    const runShim = new Function('window', match![1]);
    runShim(fakeWindow);
    const ls = fakeWindow.localStorage as Storage & Record<string, string>;
    expect(ls.getItem('best')).toBeNull();
    ls.setItem('best', '42');
    expect(ls.getItem('best')).toBe('42');
    expect(ls.best).toBe('42');
    expect(ls.length).toBe(1);
    expect(ls.key(0)).toBe('best');
    ls.removeItem('best');
    expect(ls.length).toBe(0);
    ls.score = '7';
    expect(ls.getItem('score')).toBe('7');
    ls.clear();
    expect(ls.length).toBe(0);
  });
});
