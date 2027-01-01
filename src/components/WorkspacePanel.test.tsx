import { discardEditorCopy, recoveryFiles } from '../lib/editorRecovery';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePanel } from './WorkspacePanel';

const mocks = vi.hoisted(() => ({
  getWorkspace: vi.fn(),
  workspaceGit: vi.fn(),
  workspaceSearch: vi.fn(),
  setWorkspace: vi.fn(),
  open: vi.fn(),
  openPath: vi.fn(),
  closeTerminalForTab: vi.fn(),
  editorRead: vi.fn(),
  editorReadMedia: vi.fn(),
  editorReadPdfText: vi.fn(),
  editorPreviewFile: vi.fn(),
  editorSave: vi.fn(),
  closeHandlers: [] as ((event: { preventDefault: () => void }) => Promise<void>)[],
  destroy: vi.fn(),
  finishQuit: vi.fn(),
  hideToTray: vi.fn(),
  quit: undefined as (() => void) | undefined,
  terminalMounts: [] as string[],
  terminalRoots: [] as (string | undefined)[],
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    getWorkspace: mocks.getWorkspace,
    onQuitRequested: async (fn: () => void) => { mocks.quit = fn; return () => { mocks.quit = undefined; }; },
    finishQuit: mocks.finishQuit,
    hideToTray: mocks.hideToTray,
    workspaceGit: mocks.workspaceGit,
    workspaceSearch: mocks.workspaceSearch,
    setWorkspace: mocks.setWorkspace,
    editorRead: mocks.editorRead,
    editorReadMedia: mocks.editorReadMedia,
    editorReadPdfText: mocks.editorReadPdfText,
    editorPreviewFile: mocks.editorPreviewFile,
    editorSave: mocks.editorSave,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: mocks.openPath }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: async (handler: (event: { preventDefault: () => void }) => Promise<void>) => { mocks.closeHandlers.push(handler); return () => { mocks.closeHandlers = mocks.closeHandlers.filter(item => item !== handler); }; }, destroy: mocks.destroy }) }));
vi.mock('./CodeEditor', () => ({ CodeEditor: ({ initialContent, focusLine, onChange }: { initialContent: string; focusLine?: { line: number; seq: number } | null; onChange: (value: string) => void }) => <textarea aria-label="Code" data-focus-line={focusLine?.line ?? ''} defaultValue={initialContent} onChange={event => onChange(event.target.value)} /> }));
// The real panels drive PTY/native-webview calls; the tab shell is what this
// suite covers.
vi.mock('./TerminalPanel', async () => {
  const { useEffect } = await import('react');
  return {
    // Recording real mounts proves the keyed remount per terminal tab.
    TerminalPanel: ({ tabKey, root, onMetaChange }: { tabKey: string; root?: string; onMetaChange?: (meta: { cwd?: string | null; home?: string | null; title?: string | null; processName?: string | null }) => void }) => {
      useEffect(() => { mocks.terminalMounts.push(tabKey); mocks.terminalRoots.push(root); }, []);
      return (
        <div data-testid="terminal-panel" data-root={root ?? ''}>
          <span>{tabKey}</span>
          {onMetaChange && (
            <>
              <button type="button" onClick={() => onMetaChange({ cwd: '/home/papan/Desktop/Projects/lm-code/src-tauri', home: '/home/papan', processName: 'bash', title: 'papan@host: ~/Desktop/Projects/lm-code/src-tauri' })}>Simulate cd src-tauri</button>
              <button type="button" onClick={() => onMetaChange({ cwd: '/home/papan/Desktop/Projects/lm-code/src-tauri', home: '/home/papan', processName: 'cargo', title: 'papan@host: ~/Desktop/Projects/lm-code/src-tauri' })}>Simulate cargo run</button>
            </>
          )}
        </div>
      );
    },
    closeTerminalForTab: mocks.closeTerminalForTab,
  };
});
vi.mock('./BrowserPanel', () => ({
  BrowserPanel: ({ floating, onFloat, onNavigate, onStateChange }: { floating?: boolean; onFloat?: () => void; onNavigate?: (url: string) => void; onStateChange?: (meta: { url?: string | null; title?: string | null; favicon?: string | null; loading?: boolean }) => void }) => (
    <div data-testid={floating ? 'browser-panel-floating' : 'browser-panel'}>
      {onFloat && <button type="button" onClick={onFloat}>Float preview over chat</button>}
      {onNavigate && <button type="button" onClick={() => onNavigate('https://example.com/app')}>Go example</button>}
      {onStateChange && (
        <>
          <button type="button" onClick={() => onStateChange({ url: 'https://chatgpt.com/', title: 'ChatGPT', favicon: 'data:image/png;base64,iVBORw0KGgo=', loading: false })}>Load ChatGPT</button>
          <button type="button" onClick={() => onStateChange({ url: 'https://github.com/org/repo', title: null, favicon: null, loading: true })}>Load GitHub</button>
        </>
      )}
    </div>
  ),
  closeBrowserForTab: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./EditorTree', () => ({
  WorkspaceTree: ({ onOpenFile, hidden }: { onOpenFile: (path: string) => void; hidden: boolean }) => <div hidden={hidden} data-testid="workspace-tree"><button onClick={() => onOpenFile('main.ts')}>main.ts</button></div>,
}));

describe('WorkspacePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hideToTray.mockResolvedValue(false);
    for (const root of ['/project', 'C:/workspace']) {
      for (const path of recoveryFiles(root)) discardEditorCopy(root, path);
    }
    mocks.terminalMounts.length = 0;
    mocks.terminalRoots.length = 0;
    mocks.closeHandlers.length = 0;
    mocks.getWorkspace.mockResolvedValue({ path: 'C:/workspace' });
    mocks.workspaceGit.mockResolvedValue({ branch: 'main', branches: ['main', 'dev'], status: '', diff: '' });
    mocks.workspaceSearch.mockResolvedValue({ results: [], truncated: false });
    mocks.editorRead.mockResolvedValue({ content: 'original', sha256: 'initial' });
    mocks.editorReadMedia.mockResolvedValue({ mimeType: 'application/pdf', base64: btoa('%PDF-1.4\n'), sizeBytes: 9, sha256: 'pdf', totalPages: 1, encrypted: false });
    mocks.editorReadPdfText.mockResolvedValue({ pages: [{ page: 1, chars: 5, text: 'hello' }], totalPages: 1, returnedPages: [1, 1], truncated: false, extraction: 'text-layer only' });
    mocks.editorPreviewFile.mockResolvedValue({
      kind: 'image',
      mimeType: 'image/png',
      base64: 'iVBORw0KGgo=',
      sizeBytes: 8,
      width: 1,
      height: 1,
      detectedFormat: 'png',
    });
    mocks.editorSave.mockResolvedValue({ content: 'changed', sha256: 'saved' });
  });

  it('previews a cited line without replacing the terminal and opens it in the editor on demand', async () => {
    const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
    try {
      const base = { busy: false, workspacePath: '/repo', revision: 'p:c' };
      const { rerender } = render(<WorkspacePanel {...base} panelRequest={{ kind: 'terminal', seq: 1 }} />);
      await screen.findByTestId('terminal-panel');
      const preview = (seq: number) => rerender(<WorkspacePanel {...base} panelRequest={{ kind: 'file', preview: true, path: 'src/a.ts', line: 9, seq }} />);
      preview(2);
      const dialog = await screen.findByRole('dialog', { name: 'File preview' });
      expect(await within(dialog).findByLabelText('Code')).toHaveAttribute('data-focus-line', '9');
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByTestId('terminal-panel')).toBeVisible();
      preview(3);
      fireEvent.click(await screen.findByText('Open in editor'));
      expect(await screen.findByRole('tab', { name: /a.ts/ })).toBeInTheDocument();
      expect(mocks.editorSave).not.toHaveBeenCalled();
    } finally {
      if (show) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', show);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      if (close) Object.defineProperty(HTMLDialogElement.prototype, 'close', close);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  });

  it('keeps historical patches separate from live status and reports incomplete edits', async () => {
    const source = vi.fn();
    const turn = { conversationId: 'c', turnId: 't', files: [{ path: 'a.ts', openPath: 'a.ts', kind: 'write' as const,
      added: 2, removed: 1, missing: 1, missingToolIds: ['c3'], diffs: [{id: 'a', toolId: 'c1', diff: '+first'}, {id: 'b', toolId: 'c2', diff: '+second'}] }] };
    render(<WorkspacePanel draftOwner="c" onReviewSource={source} busy={false} workspacePath="/repo" revision="p:c" panelRequest={{ kind: 'review', turn, seq: 1 }} />);
    const review = await screen.findByLabelText('Turn changes');
    expect(review).toHaveTextContent('Missing line diff');
    expect(review).toHaveTextContent('Edit 2 of 2');
    fireEvent.click(screen.getByLabelText('Show edit 2 of a.ts in chat'));
    expect(source).toHaveBeenCalledWith('t', 'c2');
    fireEvent.click(screen.getByText('Show edit without patch 1 in chat'));
    expect(source).toHaveBeenCalledWith('t', 'c3');
    expect(mocks.workspaceGit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Filter turn changes'), { target: { value: 'unrelated' } });
    expect(review).toHaveTextContent('No matching changes');
    fireEvent.click(screen.getByText('Workspace changes'));
    await waitFor(() => expect(mocks.workspaceGit).toHaveBeenCalled());
  });

  const renderPanel = () => render(<WorkspacePanel busy={false} revision="proj:conv-1" />);

  it('keeps the toggle bar inside the minimal-header-exempt container', () => {
    const { container } = renderPanel();
    expect(container.querySelector('.workspace-panel-container > .panel-toggles')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Toggle workspace panel' })).toBeInTheDocument();
  });

  it('omits the duplicate panel toggle button when toggleHost is provided', async () => {
    const user = userEvent.setup();
    const toggleHost = document.createElement('div');
    document.body.appendChild(toggleHost);
    const { unmount } = render(<WorkspacePanel toggleHost={toggleHost} busy={false} revision="proj:conv-1" />);
    try {
      const toggle = within(toggleHost).getByRole('button', { name: 'Toggle workspace panel' });
      await user.click(toggle);
      expect(screen.getByRole('complementary', { name: 'Workspace inspector' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Close inspector' })).not.toBeInTheDocument();
      await user.click(toggle);
      expect(screen.queryByRole('complementary', { name: 'Workspace inspector' })).not.toBeInTheDocument();
    } finally { unmount(); toggleHost.remove(); }
  });

  it('opens the launcher and creates tabs for every feature', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    const launcher = document.querySelector<HTMLElement>('nav.workspace-empty')!;
    expect(launcher.getAttribute('aria-label')).toBe('Workspace shortcuts');
    expect(within(launcher).getByRole('heading', { name: 'Workspace tools' })).toBeInTheDocument();
    for (const label of ['Browser', 'Terminal', 'Files', 'Diff', 'Side chat']) {
      expect(within(launcher).getByRole('button', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
    const sideChatBtn = within(launcher).getByRole('button', { name: /^Side chat/ });
    expect(sideChatBtn.querySelector('kbd')).toHaveTextContent('S');
    expect(within(launcher).getByRole('button', { name: /^Device/ }).querySelector('kbd')).toHaveTextContent('P');
    await user.click(within(launcher).getByRole('button', { name: /^Files/ }));
    expect(await screen.findByTestId('workspace-tree')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^workspace/ })).toBeInTheDocument();
    // The + menu launches a second feature tab while the first stays open.
    await user.click(document.querySelector<HTMLElement>('.workspace-add summary')!);
    await user.click(within(document.querySelector<HTMLElement>('.workspace-add nav')!).getByRole('button', { name: /^Browser/ }));
    expect(await screen.findByTestId('browser-panel')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^workspace/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Browser/ })).toBeInTheDocument();
  });

  it('supports single-letter surface shortcuts on the empty launcher and dock toggles', async () => {
    const user = userEvent.setup();
    render(<><textarea aria-label="Draft" /><WorkspacePanel busy={false} revision="proj:conv-1" /></>);
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    const panel = screen.getByRole('complementary', { name: 'Workspace inspector' });
    expect(panel).toHaveAttribute('data-dock', 'right');
    await user.click(screen.getByRole('button', { name: 'Dock panel to bottom' }));
    expect(panel).toHaveAttribute('data-dock', 'bottom');
    expect(screen.getByRole('separator', { name: 'Resize workspace panel' })).toHaveAttribute('aria-orientation', 'horizontal');
    await user.click(screen.getByRole('button', { name: 'Dock panel to right' }));
    expect(panel).toHaveAttribute('data-dock', 'right');
    expect(screen.getByRole('separator', { name: 'Resize workspace panel' })).toHaveAttribute('aria-orientation', 'vertical');
    // Typing inside a text input does not trigger single-letter surface shortcuts.
    const draft = screen.getByLabelText('Draft');
    draft.focus();
    fireEvent.keyDown(draft, { key: 't' });
    expect(screen.queryByTestId('terminal-panel')).not.toBeInTheDocument();
    // Pressing T outside an input launches Terminal from the empty surface list.
    draft.blur();
    fireEvent.keyDown(window, { key: 't' });
    expect(await screen.findByTestId('terminal-panel')).toBeInTheDocument();
  });

  it('supports keyboard shortcuts, expand, tab close, and closes on Escape', async () => {
    const user = userEvent.setup();
    renderPanel();
    fireEvent.keyDown(window, { key: '`', ctrlKey: true });
    expect(await screen.findByTestId('terminal-panel')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Expand panel' })[0]);
    expect(document.querySelector('.workspace-panel.panel-expanded')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close Terminal 1' }));
    expect(screen.queryByTestId('terminal-panel')).not.toBeInTheDocument();
    expect(mocks.closeTerminalForTab).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'G', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.workspaceGit).toHaveBeenCalled());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.workspace-panel.panel-expanded')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Workspace inspector' })).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Workspace inspector' })).not.toBeInTheDocument();
  });

  it('keeps the chat mounted beside the panel and restores the resized split after expansion', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const { unmount } = render(<><textarea aria-label="Chat draft" defaultValue="Keep this draft" /><WorkspacePanel host={host} busy={false} revision="p:c" /></>);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
      const panel = screen.getByRole('complementary', { name: 'Workspace inspector' });
      expect(host).toContainElement(panel);
      const divider = screen.getByRole('separator', { name: 'Resize workspace panel' });
      fireEvent.keyDown(divider, { key: 'End' });
      expect(divider).toHaveAttribute('aria-valuenow', '70');
      expect(panel.style.getPropertyValue('--workspace-panel-size')).toBe('70%');
      fireEvent.click(screen.getAllByRole('button', { name: 'Expand panel' })[0]);
      expect(panel).toHaveClass('panel-expanded');
      expect(screen.getByLabelText('Chat draft')).toHaveValue('Keep this draft');
      fireEvent.click(screen.getAllByRole('button', { name: 'Restore panel size' })[0]);
      expect(panel).not.toHaveClass('panel-expanded');
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '70');
      fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
      fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '70');
      fireEvent.doubleClick(screen.getByRole('separator'));
      expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '45');
    } finally { unmount(); host.remove(); }
  });

  it('resizes by dragging and stops when pointer capture is lost', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const bounds = vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 800, left: 0, top: 0, right: 1000, bottom: 800, x: 0, y: 0, toJSON: () => ({}) });
    const { unmount } = render(<WorkspacePanel host={host} busy={false} revision="p:c" />);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
      const divider = screen.getByRole('separator');
      Object.assign(divider, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
      const pointer = (type: string, clientX: number) => {
        const event = new Event(type, { bubbles: true });
        Object.assign(event, { pointerId: 1, button: 0, clientX });
        fireEvent(divider, event);
      };
      pointer('pointerdown', 550);
      pointer('pointermove', 400);
      expect(divider).toHaveAttribute('aria-valuenow', '60');
      pointer('pointermove', 0);
      expect(divider).toHaveAttribute('aria-valuenow', '70');
      pointer('lostpointercapture', 0);
      pointer('pointermove', 700);
      expect(divider).toHaveAttribute('aria-valuenow', '70');
    } finally { unmount(); host.remove(); bounds.mockRestore(); }
  });

  it('mounts a distinct TerminalPanel per terminal tab and kills that tab\'s session on close', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Terminal/ }));
    await waitFor(() => expect(mocks.terminalMounts).toHaveLength(1));
    const firstKey = mocks.terminalMounts[0];
    // The + menu spawns a second terminal tab alongside the first.
    await user.click(document.querySelector<HTMLElement>('.workspace-add summary')!);
    await user.click(within(document.querySelector<HTMLElement>('.workspace-add nav')!).getByRole('button', { name: /^Terminal/ }));
    await waitFor(() => expect(mocks.terminalMounts).toHaveLength(2));
    const secondKey = mocks.terminalMounts[1];
    expect(screen.getByTestId('terminal-panel')).toHaveTextContent(secondKey);
    // Switching back remounts a panel bound to the first tab's session.
    fireEvent.click(screen.getAllByRole('tab')[0]);
    await waitFor(() => expect(mocks.terminalMounts).toHaveLength(3));
    expect(mocks.terminalMounts[2]).toBe(firstKey);
    expect(screen.getByTestId('terminal-panel')).toHaveTextContent(firstKey);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close workspace' })[1]);
    await waitFor(() => expect(mocks.closeTerminalForTab).toHaveBeenCalledWith(secondKey));
  });

  it('shows only new and delete actions in the floating terminal toolbar without split options', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Terminal/ }));
    const toolbar = await screen.findByRole('toolbar', { name: 'Terminal actions' });
    expect(within(toolbar).getByRole('button', { name: 'New terminal' })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: 'Delete workspace' })).toBeInTheDocument();
    expect(within(toolbar).queryByRole('button', { name: /split/i })).not.toBeInTheDocument();
    await user.click(within(toolbar).getByRole('button', { name: 'New terminal' }));
    expect(screen.getAllByRole('tab', { name: /^workspace/ })).toHaveLength(2);
    await user.click(within(screen.getByRole('toolbar', { name: 'Terminal actions' })).getByRole('button', { name: 'Delete workspace' }));
    await waitFor(() => expect(mocks.closeTerminalForTab).toHaveBeenCalled());
    expect(screen.getAllByRole('tab', { name: /^workspace/ })).toHaveLength(1);
  });

  it('shows scroll tabs left and right buttons only when tabs overflow', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    fireEvent.keyDown(window, { key: '`', ctrlKey: true });
    expect(screen.queryByRole('button', { name: 'Scroll tabs left' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Scroll tabs right' })).not.toBeInTheDocument();

    const list = screen.getByRole('tablist', { name: 'Workspace tabs' });
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 180 });
    Object.defineProperty(list, 'scrollWidth', { configurable: true, value: 520 });
    Object.defineProperty(list, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    const scrollBy = vi.fn((arg: { left?: number }) => { list.scrollLeft += arg.left ?? 0; });
    list.scrollBy = scrollBy as unknown as typeof list.scrollBy;

    // Trigger recalculation by adding a second terminal tab.
    await user.click(screen.getByRole('button', { name: 'New terminal' }));
    const leftBtn = await screen.findByRole('button', { name: 'Scroll tabs left' });
    const rightBtn = screen.getByRole('button', { name: 'Scroll tabs right' });
    expect(leftBtn).toBeDisabled();
    expect(rightBtn).toBeEnabled();
    await user.click(rightBtn);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 160 }));
  });

  it('floats a browser preview over chat, collapses the panel when sole tab, and docks back', async () => {
    const user = userEvent.setup();
    const floatingHost = document.createElement('div');
    document.body.appendChild(floatingHost);
    const { unmount } = render(<WorkspacePanel floatingHost={floatingHost} busy={false} revision="proj:conv-1" />);
    try {
      await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
      await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Browser/ }));
      await user.click(await screen.findByRole('button', { name: 'Go example' }));
      await user.click(screen.getByRole('button', { name: 'Float preview over chat' }));
      expect(screen.queryByRole('complementary', { name: 'Workspace inspector' })).not.toBeInTheDocument();
      const card = await within(floatingHost).findByRole('region', { name: /Floating preview: example\.com/ });
      expect(card).toBeInTheDocument();
      expect(within(card).getByTestId('browser-panel-floating')).toBeInTheDocument();
      await user.click(within(card).getByRole('button', { name: 'Open preview in panel' }));
      expect(screen.getByRole('complementary', { name: 'Workspace inspector' })).toBeVisible();
      expect(await screen.findByTestId('browser-panel')).toBeInTheDocument();
      expect(within(floatingHost).queryByTestId('browser-panel-floating')).not.toBeInTheDocument();
    } finally {
      unmount();
      floatingHost.remove();
    }
  });

  it('brings closed tabs back in order and closes several from the menu of one', async () => {
    const user = userEvent.setup();
    const view = render(<WorkspacePanel busy={false} revision="1" panelRequest={{ kind: 'browser', seq: 1, url: 'https://example.com/one' }} />);
    await screen.findByTestId('browser-panel');
    view.rerender(<WorkspacePanel busy={false} revision="1" panelRequest={{ kind: 'browser', seq: 2, url: 'https://example.com/two' }} />);
    view.rerender(<WorkspacePanel busy={false} revision="1" panelRequest={{ kind: 'terminal', seq: 3 }} />);
    const names = () => screen.queryAllByRole('tab').map(tab => tab.textContent);
    await waitFor(() => expect(names()).toHaveLength(3));
    const [one, two] = names();
    fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Reopen/ })).toBeDisabled();
    await user.click(within(menu).getByRole('menuitem', { name: 'Close the others' }));
    await waitFor(() => expect(names()).toEqual([one]));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent(screen.getAllByRole('tab')[0], new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    await waitFor(() => expect(names()).toEqual([]));
    // The terminal is over. The pages come back, the last one first.
    fireEvent.keyDown(document.body, { key: 't', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(names()).toEqual([one]));
    fireEvent.keyDown(document.body, { key: 't', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(names()).toEqual([one, two]));
    fireEvent.keyDown(document.body, { key: 't', ctrlKey: true, shiftKey: true });
    expect(names()).toEqual([one, two]);
  });

  it('filters change counts and opens the selected patch without staging it', async () => {
    mocks.workspaceGit.mockResolvedValue({
      branch: 'main', branches: ['main'], status: ' M a.ts\n D b.py',
      files: [{ path: 'a.ts', status: ' M' }, { path: 'b.py', status: ' D' }],
      diff: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\ndiff --git a/b.py b/b.py\n--- a/b.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-def hello(): pass\n',
    });
    render(<WorkspacePanel busy={false} revision="p:c" />);
    fireEvent.keyDown(window, { key: 'G', ctrlKey: true, shiftKey: true });
    const all = await screen.findByRole('button', { name: /Changed files/ });
    expect(all).toHaveTextContent('+1 −2');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter files' }), { target: { value: 'b.py' } });
    expect(screen.queryByTitle('Review a.ts')).toBeNull();
    fireEvent.click(screen.getByTitle('Review b.py'));
    expect(screen.getByLabelText('File changes')).not.toHaveTextContent('const a');
    expect(screen.getByLabelText('File changes')).toHaveTextContent('def hello');
    fireEvent.click(all);
    // Every file gets a card of its own again.
    const cards = screen.getAllByLabelText('File changes');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('const a');
  });

  it('refetches git status when the conversation revision changes', async () => {
    const { rerender } = render(<WorkspacePanel busy={false} revision="proj:conv-1" />);
    fireEvent.keyDown(window, { key: 'G', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(mocks.workspaceGit).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Working tree clean')).toBeInTheDocument();
    // Same workspace path, different conversation: the panel must refresh.
    mocks.workspaceGit.mockResolvedValue({ branch: 'dev', branches: ['main', 'dev'], status: 'M src/app.ts', diff: '+changed' });
    rerender(<WorkspacePanel busy={false} revision="proj:conv-2" />);
    await waitFor(() => expect(mocks.workspaceGit).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('M src/app.ts')).toBeInTheDocument();
    expect(await screen.findByText('+changed')).toBeInTheDocument();
  });

  it('hides without discarding and closes all windows only after confirming', async () => {
    mocks.hideToTray.mockResolvedValueOnce(true);
    render(<WorkspacePanel busy={false} workspacePath="/project" revision="p:c"
      panelRequest={{ kind: 'file', seq: 1, path: 'src/a.ts' }} />);
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'changed' } });
    await act(async () => mocks.closeHandlers[0]({ preventDefault: vi.fn() }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.finishQuit).not.toHaveBeenCalled();
    expect(recoveryFiles('/project')).toContain('src/a.ts');
    act(() => { void mocks.closeHandlers[0]({ preventDefault: vi.fn() }); });
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(mocks.finishQuit).toHaveBeenCalledOnce());
    expect(recoveryFiles('/project')).toEqual([]);
  });

  it('checks all buffers again when a save finishes and coalesces repeated quit requests', async () => {
    const panel = (seq: number, path: string) => <WorkspacePanel busy={false} workspacePath="/project" revision="p:c"
      panelRequest={{ kind: 'file', seq, path }} />;
    const { rerender } = render(panel(1, 'src/a.ts'));
    const first = await screen.findByLabelText('Code');
    fireEvent.change(first, { target: { value: 'one' } });
    rerender(panel(2, 'src/b.ts'));
    await waitFor(() => expect(screen.getAllByLabelText('Code')).toHaveLength(2));
    const second = screen.getAllByLabelText('Code').find(editor => editor !== first)!;
    fireEvent.change(second, { target: { value: 'two' } });
    // Keep A active so the saved editor stays mounted during the B write.
    fireEvent.click(screen.getByRole('tab', { name: /a\.ts/ }));
    let finish!: (doc: { sha256: string }) => void;
    mocks.editorSave.mockResolvedValueOnce({ sha256: 'saved-one' }).mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }));
    act(() => mocks.quit!());
    fireEvent.click(await screen.findByRole('button', { name: 'Save all' }));
    await waitFor(() => expect(mocks.editorSave).toHaveBeenCalledTimes(2));
    act(() => mocks.quit!());
    expect(first).toBeVisible();
    fireEvent.change(first, { target: { value: 'newer edit' } });
    await act(async () => finish({ sha256: 'saved-two' }));
    expect(mocks.finishQuit).not.toHaveBeenCalled();
    expect(recoveryFiles('/project')).toEqual(['src/a.ts']);
    act(() => mocks.quit!());
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.finishQuit).toHaveBeenCalledOnce());
    expect(mocks.editorSave).toHaveBeenLastCalledWith('/project', 'src/a.ts', 'newer edit', 'saved-one');
    expect(mocks.hideToTray).not.toHaveBeenCalled();
  });

  it('guards tray quit and leaves the editor open after cancelled or failed saves', async () => {
    const user = userEvent.setup();
    render(<WorkspacePanel busy={false} revision="p:c" />);
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    await user.click(screen.getByRole('button', { name: 'main.ts' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'changed' } });
    act(() => mocks.quit!());
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(mocks.finishQuit).not.toHaveBeenCalled();
    mocks.editorSave.mockRejectedValueOnce(new Error('disk changed'));
    act(() => mocks.quit!());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(mocks.finishQuit).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Code')).toHaveValue('changed');
    act(() => mocks.quit!());
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(mocks.finishQuit).toHaveBeenCalledTimes(1));
  });

  it('keeps unsaved edits while Settings hides the inspector and protects tab close', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<div><WorkspacePanel busy={false} revision="p:c" /></div>);
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    await user.click(screen.getByRole('button', { name: 'main.ts' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'changed' } });
    rerender(<div style={{ display: 'none' }}><WorkspacePanel busy={false} revision="p:c" visible={false} /></div>);
    expect(screen.queryByRole('complementary', { name: 'Workspace inspector' })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.closeHandlers).toHaveLength(1));
    act(() => { void mocks.closeHandlers[0]({ preventDefault: vi.fn() }); });
    expect(await screen.findByRole('dialog')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.destroy).not.toHaveBeenCalled();
    rerender(<div><WorkspacePanel busy={false} revision="p:c" visible /></div>);
    expect(screen.getByLabelText('Code')).toHaveValue('changed');
    expect(mocks.editorRead).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close main.ts' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Code')).toHaveValue('changed');
    await user.click(screen.getByRole('button', { name: 'Close main.ts' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /main.ts/ })).not.toBeInTheDocument());
    expect(mocks.editorSave).toHaveBeenCalledWith('C:/workspace', 'main.ts', 'changed', 'initial');
  });

  it('opens terminals in the active project folder and falls back to home when no project is open', async () => {
    const user = userEvent.setup();
    mocks.getWorkspace.mockResolvedValue({ path: '' });
    const { rerender } = render(<WorkspacePanel busy={false} revision="p1:c1" workspacePath="/projects/alpha" />);
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
    await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Terminal/ }));
    await waitFor(() => expect(screen.getByTestId('terminal-panel')).toHaveAttribute('data-root', '/projects/alpha'));
    expect(mocks.terminalRoots[0]).toBe('/projects/alpha');

    // Switching projects opens a terminal rooted in the new project instead of reusing alpha's shell.
    rerender(<WorkspacePanel busy={false} revision="p2:c2" workspacePath="/projects/beta" />);
    fireEvent.keyDown(window, { key: '`', ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId('terminal-panel')).toHaveAttribute('data-root', '/projects/beta'));
    expect(mocks.terminalRoots[1]).toBe('/projects/beta');

    // With no project open, opening a terminal passes an empty root so the backend starts in home.
    rerender(<WorkspacePanel busy={false} revision="null:null" workspacePath="" />);
    fireEvent.keyDown(window, { key: '`', ctrlKey: true });
    await waitFor(() => expect(screen.getByTestId('terminal-panel')).toHaveAttribute('data-root', ''));
    expect(mocks.terminalRoots[2]).toBe('');
  });

  it('opens Side chat via launcher, S key, and Ctrl+Shift+S without interfering with file saves', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));

    // Pressing S on the empty launcher opens a Side chat tab.
    fireEvent.keyDown(window, { key: 's' });
    expect(screen.getByRole('tab', { name: /^Side chat/ })).toBeInTheDocument();
    const sideInput = await screen.findByRole('textbox', { name: 'Side chat message' });
    await user.type(sideInput, 'Quick side question');

    // Open a file tab and switch away, then verify Ctrl+Shift+S focuses Side chat without saving the file.
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    await user.click(screen.getByRole('button', { name: 'main.ts' }));
    expect(await screen.findByLabelText('Code')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'S', ctrlKey: true, shiftKey: true });
    expect(mocks.editorSave).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Side chat message' })).toHaveValue('Quick side question');

    await user.click(screen.getByRole('button', { name: 'Close Side chat' }));
    expect(screen.queryByRole('tab', { name: /^Side chat/ })).not.toBeInTheDocument();
  });

  it('opens a requested file directly on the right side with its file-type icon, line target, and bare-name resolution', async () => {
    mocks.workspaceSearch.mockResolvedValue({
      results: [{ path: 'src/components/Chat.test.tsx', kind: 'file' }],
      truncated: false,
    });
    const { rerender } = render(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'file', seq: 1, path: 'Chat.test.tsx', line: 7 }}
      />,
    );
    const tab = await screen.findByRole('tab', { name: /Chat\.test\.tsx/ });
    expect(tab.querySelector('[data-file-icon="react-test"]')).not.toBeNull();
    const editor = await screen.findByLabelText('Code');
    expect(editor).toHaveAttribute('data-focus-line', '7');
    expect(mocks.editorRead).toHaveBeenCalledWith('/repo', 'src/components/Chat.test.tsx');
    // Direct file opens give the full panel width to the editor instead of squeezing it behind the tree.
    expect(screen.queryByTestId('workspace-tree')).toBeNull();

    // Requesting a new line on the same already-open file updates focusLine without reopening a duplicate tab.
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'file', seq: 2, path: 'src/components/Chat.test.tsx', line: 24 }}
      />,
    );
    await waitFor(() => expect(screen.getByLabelText('Code')).toHaveAttribute('data-focus-line', '24'));
    expect(screen.getAllByRole('tab', { name: /Chat\.test\.tsx/ })).toHaveLength(1);
  });

  it('routes workspace images, office docs, PDFs, PR/issue/browser links, and versioned documents to the right sidebar', async () => {
    const { rerender } = render(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'file', seq: 1, path: 'assets/shot.png' }}
      />,
    );
    const imgTab = await screen.findByRole('tab', { name: /shot\.png/ });
    expect(imgTab.querySelector('[data-file-icon="image"]')).not.toBeNull();
    await waitFor(() => expect(mocks.editorPreviewFile).toHaveBeenCalledWith('/repo', 'assets/shot.png'));
    expect(await screen.findByRole('img', { name: 'shot.png' })).toBeInTheDocument();

    // PDF opens in right sidebar as a dedicated PDF tab (not FileEditor).
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'file', seq: 2, path: 'docs/spec.pdf' }}
      />,
    );
    const pdfTab = await screen.findByRole('tab', { name: /spec\.pdf/ });
    expect(pdfTab.querySelector('[data-file-icon="pdf"]')).not.toBeNull();
    expect(mocks.editorRead).not.toHaveBeenCalled();

    // PR link opens a browser tab titled PR #42 and deduplicates on repeat click.
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'browser', seq: 3, url: 'https://github.com/org/repo/pull/42', title: 'PR #42', linkKind: 'pr' }}
      />,
    );
    expect(await screen.findByRole('tab', { name: 'PR #42' })).toBeInTheDocument();
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'browser', seq: 4, url: 'https://github.com/org/repo/pull/42', title: 'PR #42', linkKind: 'pr' }}
      />,
    );
    expect(screen.getAllByRole('tab', { name: 'PR #42' })).toHaveLength(1);

    // Issue link opens a distinct browser tab.
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{ kind: 'browser', seq: 5, url: 'https://github.com/org/repo/issues/7', title: 'Issue #7', linkKind: 'issue' }}
      />,
    );
    expect(await screen.findByRole('tab', { name: 'Issue #7' })).toBeInTheDocument();

    // Code document tab renders highlighted code with version pager.
    rerender(
      <WorkspacePanel
        busy={false}
        revision="p1:c1"
        workspacePath="/repo"
        panelRequest={{
          kind: 'document',
          seq: 6,
          doc: {
            kind: 'document',
            title: 'helper.ts',
            content: 'export const v = 2;',
            language: 'typescript',
            canvas: {
              groupKey: 'code:helper.ts',
              canvasKind: 'code',
              version: 2,
              versions: [
                { id: '1', title: 'helper.ts', kind: 'code', language: 'typescript', code: 'export const v = 1;', version: 1, messageId: 'm1' },
                { id: '2', title: 'helper.ts', kind: 'code', language: 'typescript', code: 'export const v = 2;', version: 2, messageId: 'm2' },
              ],
            },
          },
        }}
      />,
    );
    expect(await screen.findByRole('tab', { name: /helper\.ts/ })).toBeInTheDocument();
    expect(await screen.findByLabelText('typescript source')).toHaveTextContent('export const v = 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Previous version' }));
    expect(await screen.findByLabelText('typescript source')).toHaveTextContent('export const v = 1;');
  });

  it('displays live browser titles with favicons, clears stale state across origins, and mirrors them in floating previews', async () => {
    const user = userEvent.setup();
    const floatingHost = document.createElement('div');
    document.body.appendChild(floatingHost);
    const { unmount } = render(<WorkspacePanel floatingHost={floatingHost} busy={false} revision="proj:conv-1" workspacePath="/projects/lm-code" />);
    try {
      await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));
      await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Browser/ }));
      await user.click(await screen.findByRole('button', { name: 'Load ChatGPT' }));
      const chatTab = await screen.findByRole('tab', { name: 'ChatGPT' });
      const favicon = chatTab.querySelector<HTMLImageElement>('img.workspace-tab-favicon');
      expect(favicon).not.toBeNull();
      expect(favicon?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
      expect(chatTab).toHaveAttribute('title', 'ChatGPT\nhttps://chatgpt.com/');

      // Floating preview card displays the same website name and favicon logo.
      await user.click(screen.getByRole('button', { name: 'Float preview over chat' }));
      const card = within(floatingHost).getByRole('region', { name: 'Floating preview: ChatGPT' });
      expect(card.querySelector('img.floating-preview-favicon')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
      await user.click(within(card).getByRole('button', { name: 'Open preview in panel' }));

      // Cross-origin navigation clears stale ChatGPT title & favicon and shows loading spinner.
      await user.click(await screen.findByRole('button', { name: 'Load GitHub' }));
      const ghTab = await screen.findByRole('tab', { name: 'github.com' });
      expect(ghTab.querySelector('img.workspace-tab-favicon')).toBeNull();
      expect(ghTab.querySelector('.is-spinning')).not.toBeNull();
    } finally {
      unmount();
      floatingHost.remove();
    }
  });

  it('tracks live folder tab name, terminal cwd and running process, and disambiguates duplicate filenames', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkspacePanel busy={false} revision="p1:c1" workspacePath="/home/papan/Desktop/Projects/lm-code" />);
    await user.click(screen.getByRole('button', { name: 'Toggle workspace panel' }));

    // Folder tab shows open folder name and updates on workspace switch.
    await user.click(within(document.querySelector<HTMLElement>('nav.workspace-empty')!).getByRole('button', { name: /^Files/ }));
    expect(await screen.findByRole('tab', { name: 'lm-code' })).toHaveAttribute('title', '/home/papan/Desktop/Projects/lm-code');
    rerender(<WorkspacePanel busy={false} revision="p2:c2" workspacePath="/home/papan/Desktop/Projects/other-app" />);
    expect(await screen.findByRole('tab', { name: 'other-app' })).toHaveAttribute('title', '/home/papan/Desktop/Projects/other-app');

    // Terminal tab opens with project folder name (alongside the folder tab) and updates live on cd and command launch.
    await user.click(document.querySelector<HTMLElement>('.workspace-add summary')!);
    await user.click(within(document.querySelector<HTMLElement>('.workspace-add nav')!).getByRole('button', { name: /^Terminal/ }));
    expect(await screen.findAllByRole('tab', { name: 'other-app' })).toHaveLength(2);
    await user.click(await screen.findByRole('button', { name: 'Simulate cd src-tauri' }));
    const cdTab = await screen.findByRole('tab', { name: 'src-tauri' });
    expect(cdTab).toHaveAttribute('title', '~/Desktop/Projects/lm-code/src-tauri');
    await user.click(screen.getByRole('button', { name: 'Simulate cargo run' }));
    expect(await screen.findByRole('tab', { name: 'cargo — src-tauri' })).toHaveAttribute('title', 'cargo — ~/Desktop/Projects/lm-code/src-tauri');

    // Duplicate file basenames show muted parent folder disambiguators.
    rerender(<WorkspacePanel busy={false} revision="p2:c2" workspacePath="/repo" panelRequest={{ kind: 'file', seq: 1, path: 'src/components/index.ts' }} />);
    rerender(<WorkspacePanel busy={false} revision="p2:c2" workspacePath="/repo" panelRequest={{ kind: 'file', seq: 2, path: 'src/lib/index.ts' }} />);
    await waitFor(() => {
      const indexTabs = screen.getAllByRole('tab', { name: /index\.ts/ });
      expect(indexTabs).toHaveLength(2);
      expect(indexTabs[0].querySelector('.workspace-tab-context')).toHaveTextContent('components');
      expect(indexTabs[1].querySelector('.workspace-tab-context')).toHaveTextContent('lib');
    });
  });
});
