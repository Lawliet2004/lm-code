import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { File, FileDiff, Files, FolderTree, Globe, Maximize2, MessagesSquare, Minimize2, PanelBottom, PanelRight, Plus, SquareTerminal, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { EditorMutation } from '../lib/api';
import { FileTypeIcon } from './FileTypeIcon';
import { TerminalPanel, closeTerminalForTab } from './TerminalPanel';
import { BrowserPanel, closeBrowserForTab } from './BrowserPanel';
import { WorkspaceTree } from './EditorTree';
import type { TreeAction } from './EditorTree';
import { FileEditor } from './FileEditor';
import type { EditorHandle } from './FileEditor';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { DialogOptions, DialogResult } from './WorkspaceDialog';
import { ReviewPanel } from './ReviewPanel';
import { SideChatPanel, type SideChatContext, type SideChatHandle } from './SideChatPanel';

type TabKind = 'review' | 'terminal' | 'browser' | 'files' | 'file' | 'sidechat';
interface WorkspaceTab { id: string; kind: TabKind; title: string; path?: string; root?: string; dirty?: boolean; focusLine?: { line: number; seq: number } | null }
export type WorkspacePanelRequest =
  | { kind: 'review' | 'terminal' | 'files' | 'sidechat'; seq: number; command?: string; quote?: string }
  | { kind: 'file'; seq: number; path: string; line?: number };
const LAUNCHERS = [
  { kind: 'browser', label: 'Browser', icon: Globe, key: 'B', shortcut: 'Ctrl+T' },
  { kind: 'terminal', label: 'Terminal', icon: SquareTerminal, key: 'T', shortcut: 'Ctrl+`' },
  { kind: 'files', label: 'Files', icon: Files, key: 'F', shortcut: 'Ctrl+P' },
  { kind: 'review', label: 'Diff', icon: FileDiff, key: 'D', shortcut: 'Ctrl+Shift+G' },
  { kind: 'sidechat', label: 'Side chat', icon: MessagesSquare, key: 'S', shortcut: 'Ctrl+Shift+S' },
] as const;
const SINGLETONS = new Set<TabKind>(['review', 'files']);
const TAB_ICONS = { review: FileDiff, terminal: SquareTerminal, browser: Globe, files: Files, file: File, sidechat: MessagesSquare } as const;
let tabSeq = 0;
function makeTab(kind: TabKind, patch: Partial<WorkspaceTab> = {}): WorkspaceTab {
  const titles = { review: 'Diff', terminal: 'Terminal', browser: 'New tab', files: 'Files', file: 'File', sidechat: 'Side chat' };
  return { id: `${kind}-${++tabSeq}`, kind, title: titles[kind], ...patch };
}

function readPanelSize(): number {
  try {
    const value = Number(localStorage.getItem('locallm-workspace-panel-size'));
    return Number.isFinite(value) && value >= 20 && value <= 80 ? value : 45;
  } catch { return 45; }
}
function readPanelDock(): 'right' | 'bottom' {
  try {
    return localStorage.getItem('locallm-workspace-panel-dock') === 'bottom' ? 'bottom' : 'right';
  } catch { return 'right'; }
}

export function WorkspacePanel({ busy, revision, visible = true, onReveal, onChooseWorkspace, reviewRequest = 0, panelRequest = null, host, toggleHost, workspacePath, sideChat }: { host?: HTMLElement | null; toggleHost?: HTMLElement | null; onChooseWorkspace?: (path: string) => Promise<string>; workspacePath?: string; busy: boolean; revision: string; visible?: boolean; onReveal?: () => void; reviewRequest?: number; panelRequest?: WorkspacePanelRequest | null; sideChat?: SideChatContext }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState(readPanelSize);
  const [resizing, setResizing] = useState(false);
  const [stacked, setStacked] = useState(false);
  const [dock, setDock] = useState<'right' | 'bottom'>(readPanelDock);
  useEffect(() => {
    try { localStorage.setItem('locallm-workspace-panel-size', String(Math.round(size))); } catch { /* ignore */ }
  }, [size]);
  useEffect(() => {
    try { localStorage.setItem('locallm-workspace-panel-dock', dock); } catch { /* ignore */ }
  }, [dock]);
  const isBottom = stacked || dock === 'bottom';
  const resizePointer = useRef<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [explorerVisible, setExplorerVisible] = useState(false);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const fileRequestSeq = useRef(0);
  const [pendingTerminalCmd, setPendingTerminalCmd] = useState<{ tabId: string; command: string; seq: number } | null>(null);
  const [pendingSideChatQuote, setPendingSideChatQuote] = useState<{ tabId: string; text: string; seq: number } | null>(null);
  const [fetchedRoot, setFetchedRoot] = useState('');
  const root = workspacePath !== undefined ? workspacePath : fetchedRoot;
  const [error, setError] = useState('');
  const [mutating, setMutating] = useState(false);
  const [fileRevision, setFileRevision] = useState(0);
  const [dialog, setDialog] = useState<{ id: number; options: DialogOptions; resolve: (value: DialogResult) => void } | null>(null);
  const dialogId = useRef(0);
  const handles = useRef(new Map<string, EditorHandle>());
  const sideChatHandles = useRef(new Map<string, SideChatHandle>());
  const dialogPending = useRef(false);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const active = tabs.find(t => t.id === activeId) ?? null;
  const treeRoot = active?.kind === 'file' ? active.root ?? root : root;
  const fileContext = active?.kind === 'files' || (active?.kind === 'file' && explorerVisible);
  const dirty = tabs.some(tab => tab.dirty);

  const requestDialog = useCallback((options: DialogOptions): Promise<DialogResult> => {
    if (dialogPending.current) return Promise.resolve({ action: 'cancel', value: '' });
    dialogPending.current = true;
    return new Promise(resolve => setDialog({ id: ++dialogId.current, options, resolve }));
  }, []);

  function updateTab(id: string, patch: Partial<WorkspaceTab>) {
    setTabs(current => current.map(tab => tab.id === id && Object.entries(patch).some(([key, value]) => tab[key as keyof WorkspaceTab] !== value) ? { ...tab, ...patch } : tab));
  }

  function openKind(kind: TabKind, fresh: boolean): string | null {
    if (dialogPending.current) return null;
    setError(''); setOpen(true);
    if (kind === 'files') setExplorerVisible(true);
    const existing = !fresh || SINGLETONS.has(kind)
      ? tabs.find(t => t.kind === kind && (kind !== 'terminal' || (t.root ?? '') === root))
      : undefined;
    if (existing) { setActiveId(existing.id); return existing.id; }
    const tab = makeTab(kind, kind === 'terminal' ? { root } : {});
    setTabs(current => [...current, tab]); setActiveId(tab.id);
    return tab.id;
  }

  function openFile(path: string, fileRoot = treeRoot, line?: number, lineSeq?: number) {
    setError(''); setOpen(true);
    const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
    const focus = line && line > 0 ? { line, seq: lineSeq ?? Date.now() } : undefined;
    const existing = tabsRef.current.find(tab => tab.kind === 'file' && tab.path === normalized && tab.root === fileRoot);
    if (existing) {
      if (focus) updateTab(existing.id, { focusLine: focus });
      setActiveId(existing.id);
      return;
    }
    const tab = makeTab('file', { title: normalized.split('/').pop() ?? normalized, path: normalized, root: fileRoot, focusLine: focus ?? null });
    setTabs(current => [...current, tab]); setActiveId(tab.id);
  }
  useEffect(() => { if (reviewRequest) openKind('review', false); }, [reviewRequest]);
  useEffect(() => {
    if (!panelRequest?.seq) return;
    if (panelRequest.kind === 'file') {
      const requestId = ++fileRequestSeq.current;
      const targetRoot = root;
      let normalized = panelRequest.path.replace(/\\/g, '/').replace(/^\/([A-Za-z]:\/)/, '$1');
      if (targetRoot) {
        const cleanRoot = targetRoot.replace(/\\/g, '/').replace(/\/+$/, '');
        if (normalized.toLowerCase().startsWith(`${cleanRoot.toLowerCase()}/`)) {
          normalized = normalized.slice(cleanRoot.length + 1);
        }
      }
      normalized = normalized.replace(/^\.\//, '');
      setExplorerVisible(false);
      if (!normalized) return;
      if (!targetRoot) {
        setOpen(true);
        setError('Choose a workspace folder first to open files.');
        return;
      }
      if (!normalized.includes('/') && targetRoot && nativeAvailable && typeof api.workspaceSearch === 'function') {
        void api.workspaceSearch(normalized, targetRoot)
          .then(data => {
            if (fileRequestSeq.current !== requestId) return;
            const results = (data.results ?? []).filter(item => item.kind !== 'directory');
            const exactRoot = results.find(item => item.path === normalized);
            const exactLeaf = results
              .filter(item => (item.path.split('/').pop() ?? '') === normalized)
              .sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0];
            const ciLeaf = results
              .filter(item => (item.path.split('/').pop() ?? '').toLowerCase() === normalized.toLowerCase())
              .sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0];
            openFile((exactRoot ?? exactLeaf ?? ciLeaf)?.path ?? normalized, targetRoot, panelRequest.line, panelRequest.seq);
          })
          .catch(() => {
            if (fileRequestSeq.current === requestId) openFile(normalized, targetRoot, panelRequest.line, panelRequest.seq);
          });
      } else {
        openFile(normalized, targetRoot, panelRequest.line, panelRequest.seq);
      }
      return;
    }
    const tabId = openKind(panelRequest.kind, false);
    if (panelRequest.kind === 'terminal' && panelRequest.command && tabId) {
      setPendingTerminalCmd({ tabId, command: panelRequest.command, seq: panelRequest.seq });
    }
    if (panelRequest.kind === 'sidechat' && panelRequest.quote && tabId) {
      setPendingSideChatQuote({ tabId, text: panelRequest.quote, seq: panelRequest.seq });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelRequest]);

  async function resolveEdits(affected: WorkspaceTab[]) {
    if (affected.some(tab => handles.current.get(tab.id)?.saving())) {
      setError('Wait for the file to finish saving.'); return false;
    }
    const modified = affected.filter(tab => handles.current.get(tab.id)?.dirty());
    if (!modified.length) return true;
    const result = await requestDialog({
      title: 'Save your changes?', message: `${modified.map(tab => tab.path).join(', ')} ${modified.length === 1 ? 'has' : 'have'} unsaved changes.`,
      confirm: modified.length === 1 ? 'Save' : 'Save all', alternate: 'Discard changes',
    });
    if (result.action === 'cancel') return false;
    if (result.action === 'alternate') return true;
    for (const tab of modified) {
      if (!await handles.current.get(tab.id)?.save()) {
        setActiveId(tab.id); setOpen(true); onReveal?.(); setError(`Could not save ${tab.path}. Your edits are still open.`); return false;
      }
    }
    return true;
  }

  function removeTabs(removed: WorkspaceTab[]) {
    const ids = new Set(removed.map(tab => tab.id));
    removed.forEach(tab => {
      if (tab.kind === 'terminal') closeTerminalForTab(tab.id);
      if (tab.kind === 'browser') void closeBrowserForTab(tab.id).catch(e => setError(errorMessage(e)));
    });
    const currentTabs = tabsRef.current;
    setTabs(current => current.filter(tab => !ids.has(tab.id)));
    setActiveId(current => {
      if (!current || !ids.has(current)) return current;
      const remaining = currentTabs.filter(tab => !ids.has(tab.id));
      const index = currentTabs.findIndex(tab => tab.id === current);
      return remaining[Math.min(Math.max(0, index - 1), remaining.length - 1)]?.id ?? null;
    });
  }

  async function closeTab(tab: WorkspaceTab) {
    if (dialogPending.current || mutating) return;
    if (tab.kind === 'sidechat') {
      const handle = sideChatHandles.current.get(tab.id);
      if (handle?.generating()) {
        const result = await requestDialog({
          title: 'Stop side chat?',
          message: 'This side chat is still generating a response. Stop it and close the tab?',
          confirm: 'Stop & close',
          destructive: true,
        });
        if (result.action !== 'confirm') return;
      }
      await handle?.cleanup();
      removeTabs([tab]);
      return;
    }
    if (await resolveEdits([tab])) removeTabs([tab]);
  }

  async function choose() {
    if (!nativeAvailable || mutating || dialogPending.current) return;
    try {
      const selected = await openDialog({ directory: true, title: 'Choose workspace' });
      if (typeof selected !== 'string' || selected === root) return;
      const files = tabs.filter(tab => tab.kind === 'file');
      if (!await resolveEdits(files)) return;
      const nextRoot = onChooseWorkspace ? await onChooseWorkspace(selected) : (await api.setWorkspace(selected), selected);
      removeTabs(files); if (workspacePath === undefined) setFetchedRoot(nextRoot); setError(''); setFileRevision(n => n + 1);
    } catch (e) { setError(errorMessage(e)); }
  }

  async function treeAction(action: TreeAction, path: string, directory: boolean) {
    if (mutating || dialogPending.current) return;
    const issuedRoot = treeRoot;
    const affected = tabs.filter(tab => tab.kind === 'file' && tab.root === issuedRoot && (tab.path === path || (directory && tab.path?.startsWith(`${path}/`))));
    let mutation: EditorMutation;
    if (action === 'delete') {
      if (affected.some(tab => handles.current.get(tab.id)?.saving())) { setError('Wait for the file to finish saving.'); return; }
      const result = await requestDialog({ title: `Delete ${directory ? 'folder' : 'file'}?`, message: `Permanently delete “${path}”${directory ? ' and all its contents' : ''}?${affected.some(tab => tab.dirty) ? ' Unsaved edits in this entry will also be discarded.' : ''} This cannot be undone.`, confirm: 'Delete', destructive: true });
      if (result.action !== 'confirm') return;
      mutation = { kind: 'delete', path, directory, recursive: directory };
    } else {
      const creating = action !== 'rename';
      const result = await requestDialog({
        title: creating ? action === 'createFile' ? 'New file' : 'New folder' : 'Rename',
        message: creating ? `Create in ${path || 'workspace root'}.` : `Rename “${path}”.`,
        input: creating ? '' : path.split('/').pop(), inputLabel: creating ? 'Name or relative path' : 'New name', confirm: creating ? 'Create' : 'Rename',
      });
      if (result.action !== 'confirm') return;
      mutation = action === 'rename' ? { kind: 'rename', path, name: result.value } : { kind: action, path: path ? `${path}/${result.value}` : result.value };
      if (action === 'rename' && !await resolveEdits(affected)) return;
    }
    setMutating(true); setError('');
    try {
      const nextPath = await api.editorMutate(issuedRoot, mutation);
      if (mutation.kind === 'delete') removeTabs(affected);
      if (mutation.kind === 'rename') setTabs(current => current.map(tab => affected.some(item => item.id === tab.id)
        ? { ...tab, path: nextPath + tab.path!.slice(path.length), title: (nextPath + tab.path!.slice(path.length)).split('/').pop()!, dirty: false } : tab));
      setFileRevision(n => n + 1);
      if (mutation.kind === 'createFile') openFile(nextPath, issuedRoot);
    } catch (e) { setError(errorMessage(e)); }
    finally { setMutating(false); }
  }

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (!visible || event.defaultPrevented || dialogPending.current || (event.target as HTMLElement | null)?.closest?.('.terminal-host')) return;
    if (event.key === 'Escape' && (event.target as HTMLElement | null)?.closest?.('.cm-editor')) return;
    if (event.key === 'Escape') { if (expanded) setExpanded(false); else setOpen(false); return; }
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement | null;
    const isEditable = Boolean(target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], .cm-editor'));
    if (!(event.ctrlKey || event.metaKey)) {
      if (!open || tabs.length > 0 || event.altKey || event.shiftKey || isEditable) return;
      const quickKind: TabKind | null = key === 'b' ? 'browser' : key === 't' ? 'terminal' : key === 'f' ? 'files' : key === 'd' ? 'review' : key === 's' ? 'sidechat' : null;
      if (quickKind) { event.preventDefault(); openKind(quickKind, false); }
      return;
    }
    if (key === 's' && !event.shiftKey && open && active?.kind === 'file') { event.preventDefault(); void handles.current.get(active.id)?.save(); return; }
    if (isEditable && !event.shiftKey && (key === 'p' || key === 't' || key === '`')) return;
    const kind: TabKind | null = key === 'g' && event.shiftKey ? 'review' : key === 's' && event.shiftKey ? 'sidechat' : !event.shiftKey && key === '`' ? 'terminal' : !event.shiftKey && key === 'p' ? 'files' : !event.shiftKey && key === 't' ? 'browser' : null;
    if (kind) { event.preventDefault(); openKind(kind, false); }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!nativeAvailable || workspacePath !== undefined) return;
    let disposed = false;
    const sync = () => api.getWorkspace().then(w => { if (!disposed) setFetchedRoot(w.path); }).catch(e => { if (!disposed) setError(errorMessage(e)); });
    void sync();
    window.addEventListener('focus', sync);
    return () => { disposed = true; window.removeEventListener('focus', sync); };
  }, [revision, workspacePath]);

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', onUnload);
    let disposed = false;
    let stop: (() => void) | undefined;
    if (nativeAvailable) void getCurrentWindow().onCloseRequested(async event => {
      event.preventDefault();
      if (await resolveEdits(tabsRef.current)) await getCurrentWindow().destroy();
    }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(e => setError(errorMessage(e)));
    return () => { disposed = true; stop?.(); window.removeEventListener('beforeunload', onUnload); };
    // resolveEdits reads current handles; tab changes must not introduce a gap
    // in the native close handler.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  useEffect(() => {
    const split = host?.parentElement;
    if (!split) return;
    const sync = () => setStacked(split.getBoundingClientRect().width < 680);
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(split);
    return () => observer.disconnect();
  }, [host]);

  // Keep the chosen split when hiding, maximizing, or switching conversations.
  const clampSize = (value: number) => Math.min(70, Math.max(25, value));
  const panel = <aside hidden={!open || !visible} style={{ '--workspace-panel-size': `${size}%` } as React.CSSProperties} className={`workspace-panel ${expanded ? 'panel-expanded' : ''} ${resizing ? 'panel-resizing' : ''}`} data-dock={dock} data-empty={tabs.length === 0 || undefined} data-native-browser={nativeAvailable && active?.kind === 'browser' || undefined} aria-label="Workspace inspector">
      {!expanded && <div className="workspace-resize-handle" role="separator" tabIndex={0} aria-label="Resize workspace panel" aria-orientation={isBottom ? 'horizontal' : 'vertical'} aria-valuemin={25} aria-valuemax={70} aria-valuenow={size} aria-valuetext={`${Math.round(size)} percent`} title="Drag to resize · Arrow keys to adjust" onDoubleClick={() => setSize(45)} onKeyDown={event => {
        const increase = isBottom ? 'ArrowUp' : 'ArrowLeft';
        const decrease = isBottom ? 'ArrowDown' : 'ArrowRight';
        if ([increase, decrease, 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          setSize(current => event.key === 'Home' ? 25 : event.key === 'End' ? 70 : clampSize(current + (event.key === increase ? 2 : -2)));
        }
      }} onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        resizePointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        setResizing(true);
      }} onPointerMove={event => {
        if (resizePointer.current !== event.pointerId) return;
        const bounds = (host?.parentElement ?? event.currentTarget.parentElement?.parentElement)?.getBoundingClientRect();
        if (!bounds) return;
        const length = isBottom ? bounds.height : bounds.width;
        if (length > 0) setSize(clampSize(100 * (isBottom ? bounds.bottom - event.clientY : bounds.right - event.clientX) / length));
      }} onPointerUp={event => {
        resizePointer.current = null;
        setResizing(false);
        event.currentTarget.releasePointerCapture(event.pointerId);
      }} onLostPointerCapture={() => { resizePointer.current = null; setResizing(false); }} onPointerCancel={() => { resizePointer.current = null; setResizing(false); }} />}
      <div className="workspace-tabs">
        {tabs.length > 0 && <div className="workspace-tab-list" role="tablist" aria-label="Workspace tabs">
          {tabs.map(tab => {
            const Icon = TAB_ICONS[tab.kind];
            return <div key={tab.id} className={`workspace-tab ${tab.id === activeId ? 'active' : ''}`}>
              <button role="tab" tabIndex={tab.id === activeId ? 0 : -1} aria-selected={tab.id === activeId} id={`tab-${tab.id}`} aria-controls={`workspace-content-${tab.id}`} onClick={() => setActiveId(tab.id)} onKeyDown={event => {
                const index = tabs.findIndex(item => item.id === tab.id);
                const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
                if (next >= 0) { event.preventDefault(); setActiveId(tabs[next].id); document.getElementById(`tab-${tabs[next].id}`)?.focus(); }
              }} title={tab.path ? `${tab.root}/${tab.path}` : tab.title}>
                {tab.kind === 'file'
                  ? <FileTypeIcon path={tab.path ?? tab.title} size={14} className="workspace-tab-icon" />
                  : <Icon size={13} className="workspace-tab-icon" />}
                <span className="workspace-tab-title">{tab.title}</span>{tab.dirty && <span className="tab-dirty" aria-label="Unsaved changes">●</span>}
              </button>
              <button className="workspace-tab-close" aria-label={`Close ${tab.title}`} onClick={() => void closeTab(tab)}><X size={12} /></button>
            </div>;
          })}
        </div>}
        <details className="app-menu workspace-add" name="application-menu">
          <summary className="icon-button" aria-label="New workspace tab" title="New workspace tab"><Plus size={16} /></summary>
          <nav className="menu" aria-label="Workspace shortcuts">{LAUNCHERS.map(item => <button key={item.kind} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); openKind(item.kind, true); }}><item.icon size={15} /><span>{item.label}</span><kbd>{item.shortcut}</kbd></button>)}</nav>
        </details>
        <div className="workspace-tabs-spacer" />
        <div className="workspace-tab-actions">
          {active?.kind === 'file' && <button className="icon-button" title={explorerVisible ? 'Hide file explorer' : 'Show file explorer'} aria-label={explorerVisible ? 'Hide file explorer' : 'Show file explorer'} aria-pressed={explorerVisible} onClick={() => setExplorerVisible(v => !v)}><FolderTree size={15} /></button>}
          <button className="icon-button" title={expanded ? 'Restore panel size' : 'Expand panel'} aria-label={expanded ? 'Restore panel size' : 'Expand panel'} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
          <button className="icon-button" title="Dock to bottom" aria-label="Dock panel to bottom" aria-pressed={dock === 'bottom' && !expanded} onClick={() => { setExpanded(false); setDock('bottom'); }}><PanelBottom size={15} /></button>
          <button className="icon-button" title="Dock to right" aria-label="Dock panel to right" aria-pressed={dock === 'right' && !expanded} onClick={() => { setExpanded(false); setDock('right'); }}><PanelRight size={15} /></button>
          <button className="icon-button" title="Close panel" aria-label={toggleHost === undefined ? 'Close inspector' : 'Close workspace panel'} onClick={() => { setOpen(false); setExpanded(false); }}><X size={15} /></button>
        </div>
      </div>
      {error && <div className="workspace-error" role="alert"><span>{error}</span><button className="icon-button" aria-label="Dismiss workspace error" onClick={() => setError('')}><X size={14} /></button></div>}
      <div className="workspace-body">
        <WorkspaceTree root={treeRoot} hidden={!open || !visible || !fileContext} revision={fileRevision} selectedPath={active?.path} disabled={mutating || busy || !nativeAvailable} onOpenFile={openFile} onChooseWorkspace={() => void choose()} onAction={(...args) => void treeAction(...args)} onError={setError} />
        <div className="workspace-tab-content">
          {tabs.length === 0 && <nav className="workspace-empty" aria-label="Workspace shortcuts"><h2>Open a surface</h2><div className="workspace-surface-list">{LAUNCHERS.map(item => <button key={item.kind} title={`${item.label} (${item.key} or ${item.shortcut})`} onClick={() => openKind(item.kind, false)}><item.icon size={16} strokeWidth={1.75} /><span>{item.label}</span><kbd>{item.key}</kbd></button>)}</div></nav>}
          {active && active.kind !== 'file' && active.kind !== 'sidechat' && <div className="workspace-feature-content" role="tabpanel" id={`workspace-content-${active.id}`} aria-labelledby={`tab-${active.id}`}>
          {open && visible && active?.kind === 'terminal' && <TerminalPanel key={active.id} tabKey={active.id} root={active.root} queuedCommand={pendingTerminalCmd?.tabId === active.id ? pendingTerminalCmd : null} />}
          {open && visible && active?.kind === 'browser' && <BrowserPanel key={active.id} tabId={active.id} onError={setError} onNavigate={url => {
            let title = 'New tab'; try { title = new URL(url).hostname || title; } catch { /* keep */ }
            updateTab(active.id, { title });
          }} />}
          {open && visible && active?.kind === 'review' && <ReviewPanel root={root} revision={`${revision}:${fileRevision}`} busy={busy} onChoose={() => void choose()} onOpenFile={path => openFile(path, root)} />}
          {active?.kind === 'files' && <div className="file-open-empty"><Files size={32} /><h2>Files</h2><p>{nativeAvailable ? root ? 'Select a file in the explorer, or create something new.' : 'Choose a workspace to start editing.' : 'Open the desktop application to edit local files.'}</p><div className="editor-empty-actions">{root ? <><button className="file-open" onClick={() => void treeAction('createFile', '', false)}>New file</button><button className="file-open" onClick={() => void treeAction('createDirectory', '', true)}>New folder</button></> : <button className="file-open" disabled={!nativeAvailable || busy} onClick={() => void choose()}>Choose workspace</button>}</div><p className="muted">Ctrl+S save · Ctrl+F find · Ctrl+Z undo</p></div>}
          </div>}
          {tabs.filter(tab => tab.kind === 'sidechat').map(tab => <div key={tab.id} className="sidechat-tab-content" hidden={!open || !visible || activeId !== tab.id} id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
            <SideChatPanel
              tabKey={tab.id}
              active={open && visible && activeId === tab.id}
              context={sideChat}
              queuedQuote={pendingSideChatQuote?.tabId === tab.id ? pendingSideChatQuote : null}
              onTitleChange={title => updateTab(tab.id, { title })}
              onCloseSelf={() => removeTabs([tab])}
              register={handle => { if (handle) sideChatHandles.current.set(tab.id, handle); else sideChatHandles.current.delete(tab.id); }}
            />
          </div>)}
          {tabs.filter(tab => tab.kind === 'file' && tab.path && tab.root).map(tab => <div key={tab.id} className="editor-tab-content" hidden={!open || !visible || activeId !== tab.id} id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
            <FileEditor root={tab.root!} path={tab.path!} active={open && visible && activeId === tab.id} focusLine={tab.focusLine} onDirty={value => updateTab(tab.id, { dirty: value })} onSaved={() => setFileRevision(n => n + 1)} register={handle => { if (handle) handles.current.set(tab.id, handle); else handles.current.delete(tab.id); }} requestDialog={requestDialog} />
          </div>)}
        </div>
      </div>
    </aside>;

  const toggleButton = (
    <button
      className={toggleHost !== undefined ? 'icon-button menubar-panel-toggle' : 'icon-button'}
      title="Toggle right sidebar"
      aria-label="Toggle workspace panel"
      aria-expanded={visible && open}
      onClick={() => {
        if (!visible) {
          onReveal?.();
          setOpen(true);
          setExpanded(false);
        } else {
          setOpen(!open);
          setExpanded(false);
        }
      }}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="2" />
        <line x1="10" y1="2" x2="10" y2="14" />
      </svg>
    </button>
  );

  return <div className="workspace-panel-container">
    {toggleHost !== undefined
      ? (toggleHost ? createPortal(toggleButton, toggleHost) : null)
      : <div className="panel-toggles" hidden={!visible || open}>{toggleButton}</div>}
    {host ? createPortal(panel, host) : panel}

    {dialog && <WorkspaceDialog key={dialog.id} options={dialog.options} onResult={result => { dialogPending.current = false; setDialog(null); dialog.resolve(result); }} />}
  </div>;
}
