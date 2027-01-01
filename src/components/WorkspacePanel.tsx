import { appSettings } from '../lib/appSettings';
import { labelFor, useOverrides, withShortcut } from '../lib/keybindings';
import { useCommands } from '../hooks/useKeybindings';
import { windowThread } from '../lib/threadWindow';
import type { TurnReviewData } from './TurnReview';
import type { PeekRequest } from './FilePeek';
import type { AttachContext } from '../lib/quotes';
import { listenRestore, readEditors, saveEditors } from '../lib/workspaceSession';
import { lazy, Suspense, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ChevronLeft, ChevronRight, CodeXml, Copy, File, FileDiff, Files, FileText, FolderOpen, FolderTree, Globe, Images, Maximize2, MessagesSquare, Minimize2, PanelBottom, PanelRight, Plus, RotateCcw, Smartphone, SquareTerminal, Trash2, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { prefersReducedMotion } from '../lib/appearance';
import type { EditorMutation } from '../lib/api';
import { classifyExternalLink, isPdfPath, type ExternalLinkKind } from '../lib/sidebarLinks';
import { openedOutside } from '../lib/openLink';
import { shouldOpenInUniversalViewer } from '../lib/fileRegistry';
import {
  browserOriginKey,
  pathBaseName,
  pathParentName,
  resolveBrowserTabDisplay,
  resolveFolderTabDisplay,
  resolveTerminalTabDisplay,
  safeFaviconDataUrl,
  type BrowserPageMeta,
  type TerminalMeta,
} from '../lib/tabLabels';
import type { SidebarDocumentPayload, SidebarOpenLinkOptions } from '../lib/sidebarContext';
import { discardEditorCopy, moveEditorCopies, recoveryFiles } from '../lib/editorRecovery';
import { browserTabTooltip, makeTab, readPanelDock, readPanelSize, type TabKind, type WorkspaceTab } from '../lib/workspaceTabs';
import { browserIconForKind, BrowserTabIcon } from './BrowserTabIcon';
import { FileTypeIcon } from './FileTypeIcon';
import { BrowserPanel } from './LazyBrowserPanel';
import { Section } from './Section';
import type { TreeAction } from './EditorTree';
import { onDemand } from '../lib/onDemand';
import type { EditorHandle } from './FileEditor';
import { menuKeys, Popover } from './ui/Popover';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { DialogOptions, DialogResult } from './WorkspaceDialog';
import type { SideChatContext, SideChatHandle } from './SideChatPanel';

export const treeCode = onDemand(() => import('./EditorTree'));
const WorkspaceTree = treeCode.component('WorkspaceTree');
const DevicePanel = lazy(() => import('./DevicePanel').then(m => ({ default: m.DevicePanel })));
const MediaLibrary = lazy(() => import('./media/MediaLibrary').then(m => ({ default: m.MediaLibrary })));
const TerminalPanel = lazy(() => import('./TerminalPanel').then(m => ({ default: m.TerminalPanel })));
const FloatingBrowserPreview = lazy(() => import('./FloatingBrowserPreview').then(m => ({ default: m.FloatingBrowserPreview })));
const FilePeek = lazy(() => import('./FilePeek').then(m => ({ default: m.FilePeek })));
const FileEditor = lazy(() => import('./FileEditor').then(m => ({ default: m.FileEditor })));
const ReviewPanel = lazy(() => import('./ReviewPanel').then(m => ({ default: m.ReviewPanel })));
const TurnReview = lazy(() => import('./TurnReview').then(m => ({ default: m.TurnReview })));
const SideChatPanel = lazy(() => import('./SideChatPanel').then(m => ({ default: m.SideChatPanel })));
const PdfSidebarViewer = lazy(() => import('./PdfSidebarViewer').then(m => ({ default: m.PdfSidebarViewer })));
const DocumentSidebarViewer = lazy(() => import('./DocumentSidebarViewer').then(m => ({ default: m.DocumentSidebarViewer })));
const ImageSidebarViewer = lazy(() => import('./sidebar/ImageSidebarViewer').then(m => ({ default: m.ImageSidebarViewer })));
const UniversalFileViewer = lazy(() => import('./sidebar/UniversalFileViewer').then(m => ({ default: m.UniversalFileViewer })));

const SideChatTab = memo(function SideChatTab({
  tab,
  active,
  context,
  queuedQuote,
  onUpdateTitle,
  onCloseTab,
  onRegister,
}: {
  tab: WorkspaceTab;
  active: boolean;
  context?: SideChatContext;
  queuedQuote: { text: string; seq: number } | null;
  onUpdateTitle: (id: string, title: string) => void;
  onCloseTab: (tab: WorkspaceTab) => void;
  onRegister: (id: string, handle: SideChatHandle | null) => void;
}) {
  const onTitleChange = useCallback((title: string) => onUpdateTitle(tab.id, title), [onUpdateTitle, tab.id]);
  const onCloseSelf = useCallback(() => onCloseTab(tab), [onCloseTab, tab]);
  const register = useCallback((handle: SideChatHandle | null) => onRegister(tab.id, handle), [onRegister, tab.id]);
  return (
    <div className="sidechat-tab-content" hidden={!active} id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
      <Section name={tab.title}>
        <SideChatPanel
          tabKey={tab.id}
          active={active}
          context={context}
          queuedQuote={queuedQuote}
          onTitleChange={onTitleChange}
          onCloseSelf={onCloseSelf}
          register={register}
        />
      </Section>
    </div>
  );
});

export type WorkspacePanelRequest =
  | { kind: 'review' | 'terminal' | 'files' | 'media' | 'sidechat'; seq: number; command?: string; quote?: string; turn?: TurnReviewData }
  | { kind: 'file'; preview?: boolean; seq: number; path: string; line?: number }
  | { kind: 'browser'; seq: number; url: string; title?: string; linkKind?: ExternalLinkKind; reuse?: boolean }
  | { kind: 'document'; seq: number; doc: SidebarDocumentPayload };
const LAUNCHERS = [
  { kind: 'browser', label: 'Browser', icon: Globe, key: 'B', command: 'panel.browser' },
  { kind: 'terminal', label: 'Terminal', icon: SquareTerminal, key: 'T', command: 'panel.terminal' },
  { kind: 'files', label: 'Files', icon: Files, key: 'F', command: 'panel.files' },
  { kind: 'media', label: 'Media', icon: Images, key: 'M', command: 'panel.media' },
  { kind: 'device', label: 'Device', icon: Smartphone, key: 'P', command: 'panel.device' },
  { kind: 'review', label: 'Diff', icon: FileDiff, key: 'D', command: 'panel.review' },
  { kind: 'sidechat', label: 'Side chat', icon: MessagesSquare, key: 'S', command: 'panel.sidechat' },
] as const;
const SINGLETONS = new Set<TabKind>(['review', 'files', 'media']);
const TAB_ICONS = {
  review: FileDiff,
  terminal: SquareTerminal,
  browser: Globe,
  files: Files,
  media: Images,
  device: Smartphone,
  file: File,
  sidechat: MessagesSquare,
  pdf: FileText,
  image: File,
  viewer: File,
  document: CodeXml,
} as const;
export const WorkspacePanel = memo(function WorkspacePanel({ busy, revision, onReviewSource, onAttachContext, draftOwner, visible = true, onReveal, onChooseWorkspace, reviewRequest = 0, panelRequest = null, host, toggleHost, floatingHost, workspacePath, sideChat, onAttachImage, onOpenWorkspaceImage: _onOpenWorkspaceImage, onFollowUp, onTopRightChange, onWindowControlsHostChange }: { host?: HTMLElement | null; toggleHost?: HTMLElement | null; floatingHost?: HTMLElement | null; onChooseWorkspace?: (path: string) => Promise<string>; workspacePath?: string; busy: boolean; revision: string; draftOwner?: string; onAttachContext?: AttachContext; visible?: boolean; onReveal?: () => void; reviewRequest?: number; onReviewSource?: (turnId: string, toolId: string) => void; panelRequest?: WorkspacePanelRequest | null; sideChat?: SideChatContext; onAttachImage?: (attachment: { name: string; dataUrl: string }) => void; onOpenWorkspaceImage?: (root: string, path: string) => void; onFollowUp?: (text: string) => void; onTopRightChange?: (occupies: boolean) => void; onWindowControlsHostChange?: (el: HTMLElement | null) => void }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState(readPanelSize);
  const [resizing, setResizing] = useState(false);
  const [stacked, setStacked] = useState(false);
  const [dock, setDock] = useState<'right' | 'bottom'>(readPanelDock);
  useEffect(() => {
    try { localStorage.setItem('lmcode-workspace-panel-size', String(Math.round(size))); } catch { /* ignore */ }
  }, [size]);
  useEffect(() => {
    try { localStorage.setItem('lmcode-workspace-panel-dock', dock); } catch { /* ignore */ }
  }, [dock]);
  const isBottom = stacked || dock === 'bottom';
  const resizePointer = useRef<number | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const dragSizeRef = useRef<number | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [explorerVisible, setExplorerVisible] = useState(false);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [floatingBrowserId, setFloatingBrowserId] = useState<string | null>(null);
  const [floatingReloadSeq, setFloatingReloadSeq] = useState(0);
  const [tabOverflow, setTabOverflow] = useState({ needed: false, left: false, right: false });
  const [peek, setPeek] = useState<PeekRequest>();
  const [turnReview, setTurnReview] = useState<TurnReviewData>();
  const fileRequestSeq = useRef(0);
  const [pendingTerminalCmd, setPendingTerminalCmd] = useState<{ tabId: string; command: string; seq: number; request: object } | null>(null);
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
  const active = tabs.find(t => t.id === activeId && t.id !== floatingBrowserId) ?? null;
  const floatingTab = floatingBrowserId ? tabs.find(t => t.id === floatingBrowserId && t.kind === 'browser') ?? null : null;
  const treeRoot = active?.kind === 'file' ? active.root ?? root : root;
  const fileContext = active?.kind === 'files' || (active?.kind === 'file' && explorerVisible);
  // The file tree keeps its state once it was there, and costs nothing before.
  const treeSeen = useRef(false);
  if (open && fileContext) treeSeen.current = true;
  const treeUsed = treeSeen.current;
  const dirty = tabs.some(tab => tab.dirty);

  const restoredRoot = useRef(false);
  useEffect(() => {
    if (!root || restoredRoot.current) return;
    restoredRoot.current = true;
    if (panelRequest || tabsRef.current.length) return;
    const layout = readEditors(root);
    if (!layout) return;
    const editors = layout.paths.map(path => makeTab('file', { root, path, title: pathBaseName(path) }));
    setTabs(editors);
    setActiveId(editors.find(tab => tab.path === layout.active)?.id ?? null);
    setOpen(layout.open);
  }, [root, panelRequest]);

  const editorPaths = JSON.stringify(tabs.filter(tab => tab.kind === 'file' && tab.root === root).map(tab => tab.path));
  const selectedPath = active?.kind === 'file' && active.root === root ? active.path : undefined;
  useEffect(() => {
    function save() {
      try { saveEditors({ root, paths: JSON.parse(editorPaths), active: selectedPath, open: open && !!selectedPath }); }
      catch { setError('Unable to remember open editors on this device.'); }
    }
    const timer = setTimeout(save, 300);
    const stop = listenRestore(save);
    window.addEventListener('pagehide', save);
    return () => { clearTimeout(timer); stop(); window.removeEventListener('pagehide', save); };
  }, [root, editorPaths, selectedPath, open]);

  const requestDialog = useCallback((options: DialogOptions): Promise<DialogResult> => {
    if (dialogPending.current) return Promise.resolve({ action: 'cancel', value: '' });
    dialogPending.current = true;
    return new Promise(resolve => setDialog({ id: ++dialogId.current, options, resolve }));
  }, []);

  const updateTab = useCallback((id: string, patch: Partial<WorkspaceTab>) => {
    setTabs(current => current.map(tab => tab.id === id && Object.entries(patch).some(([key, value]) => tab[key as keyof WorkspaceTab] !== value) ? { ...tab, ...patch } : tab));
  }, []);

  const updateTabTitle = useCallback((id: string, title: string) => {
    updateTab(id, { title });
  }, [updateTab]);

  const applyBrowserMeta = useCallback((id: string, meta: BrowserPageMeta) => {
    setTabs(current => current.map(tab => {
      if (tab.id !== id || tab.kind !== 'browser') return tab;
      const nextUrl = meta.url !== undefined ? (meta.url ?? undefined) : tab.url;
      const originChanged = meta.url !== undefined && browserOriginKey(tab.url) !== browserOriginKey(nextUrl);
      const nextPageTitle = meta.title !== undefined
        ? meta.title
        : originChanged
          ? null
          : tab.pageTitle;
      const nextFavicon = meta.favicon !== undefined
        ? safeFaviconDataUrl(meta.favicon)
        : originChanged
          ? null
          : tab.favicon;
      const nextLoading = meta.loading !== undefined ? meta.loading : tab.loading;
      const display = resolveBrowserTabDisplay({
        url: nextUrl,
        pageTitle: nextPageTitle,
        fallbackTitle: 'Browser',
        linkKind: tab.linkKind,
      });
      if (
        tab.url === nextUrl
        && tab.pageTitle === nextPageTitle
        && tab.favicon === nextFavicon
        && tab.loading === nextLoading
        && tab.title === display.title
        && tab.linkKind === display.linkKind
      ) {
        return tab;
      }
      return {
        ...tab,
        url: nextUrl,
        pageTitle: nextPageTitle,
        favicon: nextFavicon,
        loading: nextLoading,
        title: display.title,
        linkKind: display.linkKind,
      };
    }));
  }, []);

  const applyTerminalMeta = useCallback((id: string, meta: TerminalMeta) => {
    setTabs(current => current.map(tab => {
      if (tab.id !== id || tab.kind !== 'terminal') return tab;
      const nextCwd = meta.cwd !== undefined ? meta.cwd : tab.cwd;
      const nextHome = meta.home !== undefined ? meta.home : tab.home;
      const nextProcess = meta.processName !== undefined ? meta.processName : tab.processName;
      const nextOscTitle = meta.title !== undefined ? meta.title : tab.oscTitle;
      const display = resolveTerminalTabDisplay({
        cwd: nextCwd,
        home: nextHome,
        processName: nextProcess,
        oscTitle: nextOscTitle,
        fallbackRoot: tab.root,
        fallbackTitle: tab.fallbackTitle ?? 'Terminal',
      });
      if (
        tab.cwd === nextCwd
        && tab.home === nextHome
        && tab.processName === nextProcess
        && tab.oscTitle === nextOscTitle
        && tab.title === display.title
      ) {
        return tab;
      }
      return {
        ...tab,
        cwd: nextCwd,
        home: nextHome,
        processName: nextProcess,
        oscTitle: nextOscTitle,
        title: display.title,
      };
    }));
  }, []);

  const hasBrowserTabs = tabs.some(tab => tab.kind === 'browser');
  useEffect(() => {
    if (!nativeAvailable || !hasBrowserTabs) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<{
        label: string;
        url?: string | null;
        title?: string | null;
        favicon?: string | null;
        loading?: boolean;
      }>('browser-navigated', event => {
        if (cancelled) return;
        const { label, url, title, favicon, loading } = event.payload;
        if (!label?.startsWith('inspector-browser-')) return;
        const targetId = label.slice('inspector-browser-'.length);
        applyBrowserMeta(targetId, { url, title, favicon, loading });
      }))
      .then(unlisten => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [hasBrowserTabs, applyBrowserMeta]);

  useEffect(() => {
    const folderDisplay = resolveFolderTabDisplay(root);
    setTabs(current => current.map(tab => {
      if (tab.kind !== 'files') return tab;
      const nextRoot = root || undefined;
      if (tab.root === nextRoot && tab.title === folderDisplay.title) return tab;
      return { ...tab, root: nextRoot, title: folderDisplay.title };
    }));
  }, [root]);

  const registerSideChatHandle = useCallback((id: string, handle: SideChatHandle | null) => {
    if (handle) sideChatHandles.current.set(id, handle);
    else sideChatHandles.current.delete(id);
  }, []);

  const updateTabOverflow = useCallback(() => {
    const el = tabListRef.current;
    if (!el) {
      setTabOverflow(prev => (prev.needed || prev.left || prev.right ? { needed: false, left: false, right: false } : prev));
      return;
    }
    const needed = el.scrollWidth > el.clientWidth + 1;
    const left = needed && el.scrollLeft > 1;
    const right = needed && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setTabOverflow(prev => (prev.needed === needed && prev.left === left && prev.right === right ? prev : { needed, left, right }));
  }, []);

  useEffect(() => {
    if (!open || !visible) return;
    updateTabOverflow();
    const el = tabListRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateTabOverflow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs.length, open, visible, expanded, updateTabOverflow]);

  function scrollTabs(direction: -1 | 1) {
    const el = tabListRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.6));
    if (typeof el.scrollBy === 'function') el.scrollBy({ left: direction * step, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
    else el.scrollLeft += direction * step;
  }

  function floatBrowser(tabId: string) {
    const currentTabs = tabsRef.current;
    const target = currentTabs.find(t => t.id === tabId && t.kind === 'browser');
    if (!target) return;
    setFloatingBrowserId(tabId);
    const remaining = currentTabs.filter(t => t.id !== tabId);
    if (remaining.length > 0) {
      const idx = currentTabs.findIndex(t => t.id === tabId);
      setActiveId(remaining[Math.min(Math.max(0, idx - 1), remaining.length - 1)].id);
    } else {
      setOpen(false);
      setExpanded(false);
    }
  }

  function dockBrowser(tabId: string) {
    setFloatingBrowserId(null);
    setActiveId(tabId);
    setOpen(true);
  }

  function openKind(kind: TabKind, fresh: boolean): string | null {
    if (dialogPending.current) return null;
    if (kind === 'review') setTurnReview(undefined);
    setError(''); setOpen(true);
    if (kind === 'files') setExplorerVisible(true);
    const existing = !fresh || SINGLETONS.has(kind)
      ? tabs.find(t => t.kind === kind && (kind !== 'terminal' || (t.root ?? '') === root))
      : undefined;
    if (existing) {
      if (existing.id === floatingBrowserId) setFloatingBrowserId(null);
      setActiveId(existing.id);
      return existing.id;
    }
    const tab = makeTab(
      kind,
      kind === 'terminal'
        ? { root }
        : kind === 'files' || kind === 'review' || kind === 'media'
          ? { root: root || undefined }
          : {},
      tabsRef.current,
    );
    setTabs(current => [...current, tab]); setActiveId(tab.id);
    return tab.id;
  }

  function openFile(path: string, fileRoot = treeRoot, line?: number, lineSeq?: number) {
    const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
    setError(''); setOpen(true);
    if (!fileRoot) {
      setError('Choose a workspace folder first to open files.');
      return;
    }
    const existingAny = tabsRef.current.find(
      tab => (tab.kind === 'file' || tab.kind === 'pdf' || tab.kind === 'viewer')
        && tab.path === normalized
        && tab.root === fileRoot,
    );
    const focus = line && line > 0 ? { line, seq: lineSeq ?? Date.now() } : undefined;
    if (existingAny) {
      if (focus) {
        if (existingAny.kind === 'file') {
          updateTab(existingAny.id, { focusLine: focus });
        } else if (existingAny.kind === 'viewer' && !shouldOpenInUniversalViewer(normalized)) {
          updateTab(existingAny.id, { kind: 'file', focusLine: focus });
        }
      }
      setActiveId(existingAny.id);
      return;
    }
    if (isPdfPath(normalized)) {
      const title = pathBaseName(normalized) || normalized;
      const tab = makeTab('pdf', {
        title,
        path: normalized,
        root: fileRoot,
        doc: { kind: 'pdf', title, root: fileRoot, path: normalized },
      });
      setTabs(current => [...current, tab]);
      setActiveId(tab.id);
      return;
    }
    if (shouldOpenInUniversalViewer(normalized) && !focus) {
      const title = pathBaseName(normalized) || normalized;
      const tab = makeTab('viewer', {
        title,
        path: normalized,
        root: fileRoot,
      });
      setTabs(current => [...current, tab]);
      setActiveId(tab.id);
      return;
    }
    const tab = makeTab('file', { title: pathBaseName(normalized) || normalized, path: normalized, root: fileRoot, focusLine: focus ?? null });
    setTabs(current => [...current, tab]); setActiveId(tab.id);
  }

  function openBrowserUrl(rawUrl: string, options?: { title?: string; linkKind?: ExternalLinkKind; reuse?: boolean; seq?: number }) {
    const classified = classifyExternalLink(rawUrl);
    if (!classified) {
      setError('Only valid HTTP and HTTPS addresses can be opened.');
      return;
    }
    setError('');
    setOpen(true);
    const linkKind = options?.linkKind ?? classified.kind;
    const title = options?.title || classified.title;
    const currentTabs = tabsRef.current;
    const exactMatch = currentTabs.find(tab => tab.kind === 'browser' && tab.url === classified.url);
    if (exactMatch) {
      if (exactMatch.id === floatingBrowserId) setFloatingBrowserId(null);
      setActiveId(exactMatch.id);
      return;
    }
    if (options?.reuse) {
      const existing = currentTabs.find(tab => tab.kind === 'browser');
      if (existing) {
        if (existing.id === floatingBrowserId) setFloatingBrowserId(null);
        updateTab(existing.id, {
          url: classified.url,
          title,
          pageTitle: null,
          favicon: null,
          loading: nativeAvailable,
          linkKind,
          navRequest: { url: classified.url, seq: options.seq ?? Date.now() },
        });
        setActiveId(existing.id);
        return;
      }
    }
    const tab = makeTab('browser', {
      title,
      url: classified.url,
      pageTitle: null,
      favicon: null,
      loading: nativeAvailable,
      linkKind,
    }, currentTabs);
    setTabs(current => [...current, tab]);
    setActiveId(tab.id);
  }

  function openDocumentPayload(doc: SidebarDocumentPayload) {
    setError('');
    setOpen(true);
    const currentTabs = tabsRef.current;
    if (doc.kind === 'image') {
      if (doc.root && doc.path) {
        openFile(doc.path, doc.root);
        return;
      }
      const existing = currentTabs.find(tab => (
        tab.kind === 'image'
        && doc.mediaUrl
        && tab.doc?.kind === 'image'
        && tab.doc.mediaUrl === doc.mediaUrl
        && tab.title === doc.title
      ));
      if (existing) {
        setActiveId(existing.id);
        return;
      }
      const tab = makeTab('image', {
        title: doc.title || pathBaseName(doc.path) || 'Image',
        path: doc.path,
        root: doc.root,
        doc,
      }, currentTabs);
      setTabs(current => [...current, tab]);
      setActiveId(tab.id);
      return;
    }
    if (doc.kind === 'pdf') {
      const existing = currentTabs.find(tab => tab.kind === 'pdf' && (
        (doc.root && doc.path && tab.root === doc.root && tab.path === doc.path)
        || (!doc.root && !doc.path && doc.mediaUrl && tab.doc?.kind === 'pdf' && tab.doc.mediaUrl === doc.mediaUrl && tab.title === doc.title)
      ));
      if (existing) {
        setActiveId(existing.id);
        return;
      }
      const tab = makeTab('pdf', {
        title: doc.title,
        path: doc.path,
        root: doc.root,
        doc,
      }, currentTabs);
      setTabs(current => [...current, tab]);
      setActiveId(tab.id);
      return;
    }
    const groupKey = doc.canvas?.groupKey;
    const existing = currentTabs.find(tab => {
      if (tab.kind !== 'document' || tab.doc?.kind !== 'document') return false;
      if (groupKey && tab.doc.canvas?.groupKey === groupKey) return true;
      return !groupKey && !tab.doc.canvas?.groupKey
        && tab.title === doc.title
        && tab.doc.path === doc.path
        && tab.doc.content === doc.content;
    });
    if (existing) {
      updateTab(existing.id, { title: doc.title, path: doc.path, doc });
      setActiveId(existing.id);
      return;
    }
    const docTitle = doc.title || pathBaseName(doc.path) || 'Document';
    const tab = makeTab('document', {
      title: docTitle,
      path: doc.path,
      doc,
    }, currentTabs);
    setTabs(current => [...current, tab]);
    setActiveId(tab.id);
  }

  const openLinkInSidebar = useCallback((url: string, options?: SidebarOpenLinkOptions) => {
    if (openedOutside(url, setError)) return;
    openBrowserUrl(url, { title: options?.title, linkKind: options?.linkKind, reuse: options?.reuse, seq: Date.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floatingBrowserId]);

  const openWorkspaceFileFromDoc = useCallback((path: string, line?: number) => {
    openFile(path, root, line, Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    setPeek(undefined);
    setTurnReview(undefined);
    fileRequestSeq.current++;
  }, [root, draftOwner, visible]);
  useEffect(() => { if (reviewRequest) openKind('review', false); }, [reviewRequest]);
  useEffect(() => {
    if (!panelRequest?.seq) return;
    const requestId = ++fileRequestSeq.current;
    setPeek(undefined);
    if (panelRequest.kind === 'browser') {
      openBrowserUrl(panelRequest.url, {
        title: panelRequest.title,
        linkKind: panelRequest.linkKind,
        reuse: panelRequest.reuse,
        seq: panelRequest.seq,
      });
      return;
    }
    if (panelRequest.kind === 'document') {
      openDocumentPayload(panelRequest.doc);
      return;
    }
    if (panelRequest.kind === 'file') {
      const targetRoot = root;
      let normalized = panelRequest.path.replace(/\\/g, '/').replace(/^\/([A-Za-z]:\/)/, '$1');
      if (targetRoot) {
        const cleanRoot = targetRoot.replace(/\\/g, '/').replace(/\/+$/, '');
        if (normalized.toLowerCase().startsWith(`${cleanRoot.toLowerCase()}/`)) {
          normalized = normalized.slice(cleanRoot.length + 1);
        }
      }
      normalized = normalized.replace(/^\.\//, '');
      const show = (path: string) => {
        if (fileRequestSeq.current !== requestId) return;
        if (panelRequest.preview && nativeAvailable && !isPdfPath(path) && !shouldOpenInUniversalViewer(path)
          && !tabsRef.current.some(t => t.root === targetRoot && t.path === path && t.dirty)) {
          setPeek({ path, root: targetRoot, line: panelRequest.line, seq: panelRequest.seq });
        } else {
          setExplorerVisible(false);
          openFile(path, targetRoot, panelRequest.line, panelRequest.seq);
        }
      };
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
            show((exactRoot ?? exactLeaf ?? ciLeaf)?.path ?? normalized);
          })
          .catch(() => {
            show(normalized);
          });
      } else {
        show(normalized);
      }
      return;
    }
    const tabId = openKind(panelRequest.kind, false);
    if (panelRequest.kind === 'review' && tabId) setTurnReview(panelRequest.turn);
    if (panelRequest.kind === 'terminal' && panelRequest.command && tabId) {
      setPendingTerminalCmd({ tabId, request: panelRequest, command: panelRequest.command, seq: panelRequest.seq });
    }
    if (panelRequest.kind === 'sidechat' && panelRequest.quote && tabId) {
      setPendingSideChatQuote({ tabId, text: panelRequest.quote, seq: panelRequest.seq });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelRequest]);

  function discardCopies(discard: WorkspaceTab[]) {
    for (const tab of discard) if (tab.root && tab.path) discardEditorCopy(tab.root, tab.path);
  }

  // Null cancels the action. Discard only after the requested operation
  // succeeds so a failed rename or workspace switch leaves copies intact.
  async function resolveEdits(affected: WorkspaceTab[]): Promise<WorkspaceTab[] | null> {
    if (affected.some(tab => handles.current.get(tab.id)?.saving())) {
      setOpen(true); onReveal?.(); setError('Wait for the file to finish saving.'); return null;
    }
    const modified = affected.filter(tab => handles.current.get(tab.id)?.dirty());
    if (!modified.length) return [];
    const result = await requestDialog({
      title: 'Save your changes?', message: `${modified.map(tab => tab.path).join(', ')} ${modified.length === 1 ? 'has' : 'have'} unsaved changes.`,
      confirm: modified.length === 1 ? 'Save' : 'Save all', alternate: 'Discard changes',
    });
    if (result.action === 'cancel') return null;
    if (result.action === 'alternate') return modified;
    for (const tab of modified) {
      if (!await handles.current.get(tab.id)?.save()) {
        setActiveId(tab.id); setOpen(true); onReveal?.(); setError(`Could not save ${tab.path}. Your edits are still open.`); return null;
      }
    }
    if (affected.some(tab => handles.current.get(tab.id)?.dirty() || handles.current.get(tab.id)?.saving())) {
      setError('A file changed while saving. Review the remaining edits before closing.');
      return null;
    }
    return [];
  }

  const removeTabs = useCallback((removed: WorkspaceTab[]) => {
    const ids = new Set(removed.map(tab => tab.id));
    removed.forEach(tab => {
      if (tab.kind === 'terminal') void import('./TerminalPanel').then(m => m.closeTerminalForTab(tab.id)).catch(() => {});
      if (tab.kind === 'browser') void import('./BrowserPanel').then(m => m.closeBrowserForTab(tab.id)).catch(e => setError(errorMessage(e)));
    });
    const currentTabs = tabsRef.current;
    setTabs(current => current.filter(tab => !ids.has(tab.id)));
    setFloatingBrowserId(current => (current && ids.has(current) ? null : current));
    setActiveId(current => {
      if (!current || !ids.has(current)) return current;
      const remaining = currentTabs.filter(tab => !ids.has(tab.id));
      const index = currentTabs.findIndex(tab => tab.id === current);
      return remaining[Math.min(Math.max(0, index - 1), remaining.length - 1)]?.id ?? null;
    });
  }, []);

  const removeSingleTab = useCallback((tab: WorkspaceTab) => removeTabs([tab]), [removeTabs]);
  /** What was closed, the latest at the end. A side chat and a terminal are over when they close. */
  const closed = useRef<WorkspaceTab[]>([]);
  const [closedCount, setClosedCount] = useState(0);
  const forget = (list: WorkspaceTab[]) => { closed.current = list; setClosedCount(list.length); };
  function reopenTab() {
    const tab = closed.current[closed.current.length - 1];
    if (!tab || !visible || dialogPending.current) return false;
    forget(closed.current.slice(0, -1));
    if (SINGLETONS.has(tab.kind)) openKind(tab.kind, false);
    else if (tab.kind === 'browser' && tab.url && classifyExternalLink(tab.url)) openBrowserUrl(tab.url, { title: tab.pageTitle || undefined, linkKind: tab.linkKind });
    else if (tab.root && tab.path) openFile(tab.path, tab.root);
    else if (tab.doc) openDocumentPayload(tab.doc);
    else { const again = makeTab(tab.kind, { title: tab.title, url: tab.url, linkKind: tab.linkKind }, tabsRef.current); setOpen(true); setTabs(current => [...current, again]); setActiveId(again.id); }
    return true;
  }
  /** The keyboard's way to the same menu is Shift+F10 on a tab. */
  const [tabMenu, setTabMenu] = useState<string>();
  const tabMenuAnchor = useRef<HTMLElement | null>(null);
  async function closeOthers(keep: WorkspaceTab, others: WorkspaceTab[]) {
    if (keep.id !== floatingBrowserId) setActiveId(keep.id);
    for (const tab of others) if (!await closeTab(tab)) return;
  }

  /** `false` when the tab stays. */
  async function closeTab(tab: WorkspaceTab): Promise<boolean> {
    if (dialogPending.current || mutating) return false;
    if (tab.kind === 'sidechat') {
      const handle = sideChatHandles.current.get(tab.id);
      if (handle?.generating()) {
        const result = await requestDialog({
          title: 'Stop side chat?',
          message: 'This side chat is still generating a response. Stop it and close the tab?',
          confirm: 'Stop & close',
          destructive: true,
        });
        if (result.action !== 'confirm') return false;
      }
      await handle?.cleanup();
      removeTabs([tab]);
      return true;
    }
    if (tab.kind === 'terminal' && tab.processName && appSettings().askTerminal) {
      const { action } = await requestDialog({ title: `Stop ${tab.processName}?`, message: `${tab.processName} is still running in this terminal. Closing the terminal ends it.`, confirm: 'Close terminal', destructive: true });
      if (action !== 'confirm') return false;
    }
    const discard = await resolveEdits([tab]);
    if (!discard) return false;
    discardCopies(discard);
    if (tab.kind !== 'terminal' && !(tab.kind === 'browser' && !tab.url)) forget([...closed.current, tab].slice(-20));
    removeTabs([tab]);
    return true;
  }

  async function choose() {
    if (!nativeAvailable || mutating || dialogPending.current) return;
    try {
      const selected = await openDialog({ directory: true, title: 'Choose workspace' });
      if (typeof selected !== 'string' || selected === root) return;
      const files = tabs.filter(tab => tab.kind === 'file');
      const discard = await resolveEdits(files);
      if (!discard) return;
      const nextRoot = onChooseWorkspace ? await onChooseWorkspace(selected) : (await api.setWorkspace(selected), selected);
      discardCopies(discard);
      removeTabs(files); if (workspacePath === undefined) setFetchedRoot(nextRoot); setError(''); setFileRevision(n => n + 1);
    } catch (e) { setError(errorMessage(e)); }
  }

  async function treeAction(action: TreeAction, path: string, directory: boolean) {
    if (mutating || dialogPending.current) return;
    const issuedRoot = treeRoot;
    const affected = tabs.filter(tab => (tab.kind === 'file' || tab.kind === 'pdf' || tab.kind === 'viewer' || tab.kind === 'image') && tab.root === issuedRoot && (tab.path === path || (directory && tab.path?.startsWith(`${path}/`))));
    let discard: WorkspaceTab[] | null = [];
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
      if (action === 'rename') discard = await resolveEdits(affected);
      if (!discard) return;
    }
    setMutating(true); setError('');
    try {
      const nextPath = await api.editorMutate(issuedRoot, mutation);
      discardCopies(discard);
      if (mutation.kind === 'rename' && !moveEditorCopies(issuedRoot, path, nextPath, directory)) {
        setError('Renamed on disk. Some unsaved recovery copies are still listed at their old paths.');
      }
      if (mutation.kind === 'delete') {
        for (const name of recoveryFiles(issuedRoot)) {
          if (name === path || (directory && name.startsWith(path + '/'))) discardEditorCopy(issuedRoot, name);
        }
        removeTabs(affected);
      }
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
    // An editor or a dialog in front of the panel uses Escape for itself.
    if (event.key === 'Escape' && (event.target as HTMLElement | null)?.closest?.('.cm-editor, dialog')) return;
    if (event.key === 'Escape') { if (expanded) setExpanded(false); else setOpen(false); return; }
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement | null;
    if (!(event.ctrlKey || event.metaKey)) {
      const isEditable = Boolean(target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], .cm-editor'));
      if (!open || tabs.length > 0 || event.altKey || event.shiftKey || isEditable) return;
      const quickKind = LAUNCHERS.find(item => item.key.toLowerCase() === key)?.kind;
      if (quickKind) { event.preventDefault(); openKind(quickKind, false); }
      return;
    }
    // In the message box this key stashes the draft.
    if (key === 's' && !event.shiftKey && !event.altKey && open && active?.kind === 'file' && !target?.closest?.('.composer-region')) {
      event.preventDefault();
      void handles.current.get(active.id)?.save();
    }
  };
  /** The same key opens a tool and puts it away again. */
  const toggleKind = (kind: TabKind) => () => {
    if (!visible || dialogPending.current) return false;
    // A terminal belongs to a project. Another project's one does not count.
    if (open && active?.kind === kind && (kind !== 'terminal' || (active.root ?? '') === root)) { setOpen(false); setExpanded(false); }
    else openKind(kind, false);
  };
  const stepTab = (step: -1 | 1) => () => {
    if (!visible || !open || tabs.length < 2) return false;
    const index = tabs.findIndex(tab => tab.id === activeId);
    setActiveId(tabs[(index + step + tabs.length) % tabs.length].id);
  };
  useCommands({
    ...Object.fromEntries(LAUNCHERS.map(item => [item.command, toggleKind(item.kind)])),
    'panel.toggle': () => {
      if (!visible) onReveal?.();
      setOpen(!visible || !open);
      setExpanded(false);
    },
    'panel.maximize': () => {
      if (!visible) return false;
      setOpen(true);
      setExpanded(!open || !expanded);
    },
    'panel.closeTab': () => {
      if (!visible || !open) return false;
      if (active) void closeTab(active);
      else setOpen(false);
    },
    'panel.reopenTab': reopenTab,
    'panel.nextTab': stepTab(1),
    'panel.previousTab': stepTab(-1),
  });
  useOverrides();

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
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const closePending = useRef(false);
  const resolveClose = useRef(resolveEdits);
  resolveClose.current = resolveEdits;
  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    const listeners: Array<() => void> = [];
    const listen = (subscription: Promise<() => void>) => {
      void subscription.then(stop => { if (disposed) stop(); else listeners.push(stop); })
        .catch(e => setError(errorMessage(e)));
    };
    async function close(quit: boolean, restart = false) {
      if (disposed || closePending.current || dialogPending.current) return;
      closePending.current = true;
      try {
        if (!windowThread && !quit && api.hideToTray && await api.hideToTray()) return;
        const discard = await resolveClose.current(tabsRef.current);
        if (!discard || disposed) return;
        if (tabsRef.current.some(tab => {
          const handle = handles.current.get(tab.id);
          return handle?.saving() || (handle?.dirty() && !discard.some(item => item.id === tab.id));
        })) {
          setError('An editor changed while closing. Review its edits and try again.');
          return;
        }
        discardCopies(discard);
        if (windowThread) { await getCurrentWindow().destroy(); return; }
        const working = appSettings().askQuit ? (await api.listActiveRuns?.().catch(() => []))?.length ?? 0 : 0;
        if (working && !disposed) {
          const { action } = await requestDialog({ title: 'Quit while agents work?', message: `${working === 1 ? 'One thread is' : `${working} threads are`} still working. Quitting stops ${working === 1 ? 'it' : 'them'}. LM Code can also go on without a window.`, confirm: 'Quit', alternate: 'Keep working', alternateSafe: true, destructive: true });
          if (action === 'alternate' && await api.hideToTray(true)) return;
          if (action !== 'confirm') return;
        }
        // A hidden voice window may outlive the main window. Finish all
        // windows together after a confirmed non-background close.
        await (restart ? api.finishQuit(true) : api.finishQuit());
      } catch (e) { setError(errorMessage(e)); }
      finally { closePending.current = false; }
    }
    listen(getCurrentWindow().onCloseRequested(event => {
      event.preventDefault();
      return close(false);
    }));
    if (!windowThread && api.onQuitRequested) listen(api.onQuitRequested(restart => void close(true, restart)));
    return () => { disposed = true; listeners.forEach(stop => stop()); };
  }, []);

  useEffect(() => {
    const split = host?.parentElement;
    if (!split) return;
    const sync = () => {
      const width = split.getBoundingClientRect().width;
      setStacked(width > 0 && width < 680);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(split);
    return () => observer.disconnect();
  }, [host]);

  useEffect(() => {
    if (!activeId || !open || !visible) return;
    document.getElementById(`tab-${activeId}`)?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeId, open, visible]);

  // Keep the chosen split when hiding, maximizing, or switching conversations.
  const integratedTopRight = toggleHost !== undefined && onTopRightChange !== undefined;
  const occupiesTopRight = integratedTopRight && visible && open && (expanded || !isBottom);
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreToggleFocusRef = useRef(false);
  useLayoutEffect(() => {
    onTopRightChange?.(occupiesTopRight);
  }, [occupiesTopRight, onTopRightChange]);
  useLayoutEffect(() => {
    if (restoreToggleFocusRef.current) {
      restoreToggleFocusRef.current = false;
      toggleBtnRef.current?.focus();
    }
  }, [occupiesTopRight]);
  useLayoutEffect(() => () => {
    onTopRightChange?.(false);
    onWindowControlsHostChange?.(null);
  }, [onTopRightChange, onWindowControlsHostChange]);
  const toggleButton = (
    <button
      ref={toggleBtnRef}
      className={toggleHost !== undefined ? 'icon-button menubar-panel-toggle' : 'icon-button'}
      title={withShortcut('Toggle right sidebar', 'panel.toggle')}
      aria-label="Toggle workspace panel"
      aria-expanded={visible && open}
      onClick={() => {
        if (integratedTopRight && document.activeElement === toggleBtnRef.current) {
          restoreToggleFocusRef.current = true;
        }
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
  const clampSize = (value: number) => Math.min(70, Math.max(25, value));
  const dragBoundsRef = useRef<DOMRect | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const finishResize = () => {
    if (resizeRafRef.current !== null) {
      cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = null;
    }
    resizePointer.current = null;
    dragBoundsRef.current = null;
    setResizing(false);
    if (dragSizeRef.current !== null) {
      const committed = dragSizeRef.current;
      dragSizeRef.current = null;
      setSize(committed);
    }
  };
  const recovered = useMemo(() => active?.kind === 'files' && root ? recoveryFiles(root) : [],
    [root, active?.kind, fileRevision]);
  const menuTab = tabMenu ? tabs.find(tab => tab.id === tabMenu) : undefined;
  const panel = <aside ref={panelRef} hidden={!open || !visible} style={{ '--workspace-panel-size': `${size}%` } as React.CSSProperties} className={`workspace-panel ${expanded ? 'panel-expanded' : ''} ${resizing ? 'panel-resizing' : ''}`} data-dock={dock} data-empty={tabs.length === 0 || undefined} data-native-browser={nativeAvailable && active?.kind === 'browser' || undefined} aria-label="Workspace inspector">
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
        dragSizeRef.current = size;
        dragBoundsRef.current = (host?.parentElement ?? event.currentTarget.parentElement?.parentElement)?.getBoundingClientRect() ?? null;
        event.currentTarget.setPointerCapture(event.pointerId);
        setResizing(true);
      }} onPointerMove={event => {
        if (resizePointer.current !== event.pointerId) return;
        const bounds = dragBoundsRef.current ?? (host?.parentElement ?? event.currentTarget.parentElement?.parentElement)?.getBoundingClientRect();
        if (!bounds) return;
        const length = isBottom ? bounds.height : bounds.width;
        if (length > 0) {
          const next = clampSize(100 * (isBottom ? bounds.bottom - event.clientY : bounds.right - event.clientX) / length);
          dragSizeRef.current = next;
          event.currentTarget.setAttribute('aria-valuenow', String(next));
          event.currentTarget.setAttribute('aria-valuetext', Math.round(next) + ' percent');
          if (resizeRafRef.current === null) {
            resizeRafRef.current = requestAnimationFrame(() => {
              resizeRafRef.current = null;
              const value = dragSizeRef.current;
              if (value === null) return;
              panelRef.current?.style.setProperty('--workspace-panel-size', `${value}%`);
            });
          }
        }
      }} onPointerUp={event => {
        if (resizeRafRef.current !== null) {
          cancelAnimationFrame(resizeRafRef.current);
          resizeRafRef.current = null;
        }
        finishResize();
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }} onLostPointerCapture={finishResize} onPointerCancel={finishResize} />}
      <div className="workspace-tabs" data-window-controls={occupiesTopRight || undefined}>
        {tabs.length > 0 && <div
          ref={tabListRef}
          className="workspace-tab-list"
          role="tablist"
          aria-label="Workspace tabs"
          onScroll={updateTabOverflow}
          onWheel={event => {
            const el = tabListRef.current;
            if (!el || el.scrollWidth <= el.clientWidth) return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && !event.ctrlKey && !event.metaKey) {
              el.scrollLeft += event.deltaY;
            }
          }}
        >
          {(() => {
            const nameCounts = new Map<string, number>();
            for (const item of tabs) {
              if ((item.kind === 'file' || item.kind === 'pdf' || item.kind === 'viewer' || item.kind === 'image') && item.path) {
                nameCounts.set(item.title, (nameCounts.get(item.title) ?? 0) + 1);
              }
            }
            return tabs.map(tab => {
              const Icon = tab.kind === 'files'
                ? (tab.root ? FolderOpen : Files)
                : tab.kind === 'browser'
                  ? browserIconForKind(tab.linkKind)
                  : TAB_ICONS[tab.kind];
              const isFloating = tab.id === floatingBrowserId;
              const iconPath = tab.kind === 'file' || tab.kind === 'pdf' || tab.kind === 'viewer' || tab.kind === 'image'
                ? tab.path ?? (tab.kind === 'pdf' ? `${tab.title}.pdf` : tab.title)
                : tab.kind === 'document' && tab.doc?.kind === 'document'
                  ? tab.doc.path ?? tab.title
                  : null;
              const duplicateContext = (tab.kind === 'file' || tab.kind === 'pdf' || tab.kind === 'viewer' || tab.kind === 'image')
                && tab.path
                && (nameCounts.get(tab.title) ?? 0) > 1
                ? pathParentName(tab.path)
                : '';
              const tabTooltip = tab.kind === 'browser'
                ? browserTabTooltip(tab, isFloating)
                : tab.kind === 'terminal'
                  ? resolveTerminalTabDisplay({
                      cwd: tab.cwd,
                      home: tab.home,
                      processName: tab.processName,
                      oscTitle: tab.oscTitle,
                      fallbackRoot: tab.root,
                      fallbackTitle: tab.fallbackTitle ?? tab.title,
                    }).tooltip
                  : tab.kind === 'files'
                    ? resolveFolderTabDisplay(tab.root).tooltip
                    : tab.path
                      ? `${tab.root ? `${tab.root}/` : ''}${tab.path}`
                      : tab.root && tab.kind === 'review'
                        ? `Diff — ${tab.root}`
                        : tab.title;
              return <div key={tab.id} className={`workspace-tab ${tab.id === activeId && !isFloating ? 'active' : ''} ${isFloating ? 'is-floating' : ''}`}
                onContextMenu={event => { event.preventDefault(); tabMenuAnchor.current = event.currentTarget; setTabMenu(tab.id); }}
                onAuxClick={event => { if (event.button === 1) { event.preventDefault(); void closeTab(tab); } }}>
                <button role="tab" tabIndex={tab.id === activeId && !isFloating ? 0 : -1} aria-selected={tab.id === activeId && !isFloating} id={`tab-${tab.id}`} aria-controls={`workspace-content-${tab.id}`} onClick={() => { if (isFloating) dockBrowser(tab.id); else setActiveId(tab.id); }} onKeyDown={event => {
                  const index = tabs.findIndex(item => item.id === tab.id);
                  const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
                  if (next >= 0) { event.preventDefault(); setActiveId(tabs[next].id); document.getElementById(`tab-${tabs[next].id}`)?.focus(); }
                }} title={tabTooltip}>
                  {tab.kind === 'browser'
                    ? <BrowserTabIcon url={tab.url} linkKind={tab.linkKind} favicon={tab.favicon} loading={tab.loading} size={13} />
                    : iconPath
                      ? <FileTypeIcon path={iconPath} size={14} className="workspace-tab-icon" />
                      : <Icon size={13} className="workspace-tab-icon" />}
                  <span className="workspace-tab-title">{tab.title}</span>{duplicateContext && <span className="workspace-tab-context">{duplicateContext}</span>}{tab.dirty && <span className="tab-dirty" aria-label="Unsaved changes">●</span>}
                </button>
                <button className="workspace-tab-close" aria-label={`Close ${tab.title}`} onClick={() => void closeTab(tab)}><X size={12} /></button>
              </div>;
            });
          })()}
        </div>}
        {menuTab && <Popover open onClose={() => setTabMenu(undefined)} anchor={tabMenuAnchor} role="menu" label={`Actions for ${menuTab.title}`} className="ui-menu" onKeyDown={menuKeys}>
          {[
            { label: 'Close', icon: <X size={14} />, shortcut: menuTab.id === activeId ? 'panel.closeTab' : undefined, run: () => void closeTab(menuTab) },
            { label: 'Close the others', disabled: tabs.length < 2, run: () => void closeOthers(menuTab, tabs.filter(tab => tab.id !== menuTab.id)) },
            { label: 'Close those to the right', disabled: tabs[tabs.length - 1]?.id === menuTab.id, run: () => void closeOthers(menuTab, tabs.slice(tabs.findIndex(tab => tab.id === menuTab.id) + 1)) },
            { label: 'Reopen the last closed tab', icon: <RotateCcw size={14} />, shortcut: 'panel.reopenTab', disabled: !closedCount, run: () => void reopenTab() },
            ...(menuTab.url || menuTab.path ? [{ label: menuTab.url ? 'Copy address' : 'Copy path', icon: <Copy size={14} />, run: () => void navigator.clipboard.writeText(menuTab.url ?? (menuTab.root ? `${menuTab.root}/${menuTab.path}` : menuTab.path!)).catch(e => setError(errorMessage(e))) }] : []),
          ].map(item => <button key={item.label} type="button" role="menuitem" disabled={item.disabled} onClick={() => { setTabMenu(undefined); item.run(); }}>{item.icon ?? <span className="ui-menu-space" />}{item.label}{item.shortcut && labelFor(item.shortcut) && <kbd>{labelFor(item.shortcut)}</kbd>}</button>)}
        </Popover>}
        <details className="app-menu workspace-add" name="application-menu">
          <summary className="icon-button" aria-label="New workspace tab" title="New workspace tab"><Plus size={16} /></summary>
          <nav className="menu" aria-label="Workspace shortcuts">{LAUNCHERS.map(item => <button key={item.kind} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); openKind(item.kind, true); }}><item.icon size={15} /><span>{item.label}</span><kbd>{labelFor(item.command)}</kbd></button>)}</nav>
        </details>
        {tabOverflow.needed && (
          <div className="workspace-tab-scroll-controls">
            <button type="button" className="icon-button" aria-label="Scroll tabs left" title="Scroll tabs left" disabled={!tabOverflow.left} onClick={() => scrollTabs(-1)}><ChevronLeft size={14} /></button>
            <button type="button" className="icon-button" aria-label="Scroll tabs right" title="Scroll tabs right" disabled={!tabOverflow.right} onClick={() => scrollTabs(1)}><ChevronRight size={14} /></button>
          </div>
        )}
        <div
          className="workspace-tabs-spacer"
          data-tauri-drag-region={occupiesTopRight || undefined}
          onDoubleClick={occupiesTopRight ? () => {
            if (nativeAvailable) void getCurrentWindow().toggleMaximize().catch(e => setError(errorMessage(e)));
          } : undefined}
        />
        <div className="workspace-tab-actions">
          {active?.kind === 'file' && <button className="icon-button" title={explorerVisible ? 'Hide file explorer' : 'Show file explorer'} aria-label={explorerVisible ? 'Hide file explorer' : 'Show file explorer'} aria-pressed={explorerVisible} onClick={() => setExplorerVisible(v => !v)}><FolderTree size={15} /></button>}
          <button className="icon-button" title={expanded ? 'Exit full view' : 'Full view'} aria-label={expanded ? 'Restore panel size' : 'Expand panel'} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
          <button className="icon-button" title="Dock to bottom" aria-label="Dock panel to bottom" aria-pressed={dock === 'bottom' && !expanded} onClick={() => { setExpanded(false); setDock('bottom'); }}><PanelBottom size={15} /></button>
          {!occupiesTopRight && <button className="icon-button" title="Dock to right" aria-label="Dock panel to right" aria-pressed={dock === 'right' && !expanded} onClick={() => { setExpanded(false); setDock('right'); }}><PanelRight size={15} /></button>}
          {occupiesTopRight
            ? toggleButton
            : <button className="icon-button" title="Close panel" aria-label={toggleHost === undefined ? 'Close inspector' : 'Close workspace panel'} onClick={() => { setOpen(false); setExpanded(false); }}><X size={15} /></button>}
        </div>
        {occupiesTopRight && <span className="workspace-window-controls-slot" ref={onWindowControlsHostChange} />}
      </div>
      {error && <div className="workspace-error" role="alert"><span>{error}</span><button className="icon-button" aria-label="Dismiss workspace error" onClick={() => setError('')}><X size={14} /></button></div>}
      <div className="workspace-body">
        {treeUsed && <Suspense fallback={null}><WorkspaceTree root={treeRoot} hidden={!open || !visible || !fileContext} revision={fileRevision} selectedPath={active?.path} disabled={mutating || busy || !nativeAvailable} onOpenFile={openFile} onChooseWorkspace={() => void choose()} onAction={(...args) => void treeAction(...args)} onError={setError} /></Suspense>}
        <div className="workspace-tab-content">
          {tabs.length === 0 && <nav className="workspace-empty" aria-label="Workspace shortcuts"><h2>Workspace tools</h2><div className="workspace-surface-list">{LAUNCHERS.map(item => <button key={item.kind} title={[item.label, `(${[item.key, labelFor(item.command)].filter(Boolean).join(' or ')})`].join(' ')} onClick={() => openKind(item.kind, false)}><item.icon size={16} strokeWidth={1.75} /><span>{item.label}</span><kbd>{item.key}</kbd></button>)}</div></nav>}
          {active && active.kind !== 'file' && active.kind !== 'sidechat' && active.kind !== 'pdf' && active.kind !== 'image' && active.kind !== 'viewer' && active.kind !== 'document' && <div className="workspace-feature-content" role="tabpanel" id={`workspace-content-${active.id}`} aria-labelledby={`tab-${active.id}`}>
          <Section key={active.id} name={active.title}>
            {open && visible && active?.kind === 'terminal' && (
              <div className="terminal-pane-wrap">
                <div className="terminal-floating-actions" role="toolbar" aria-label="Terminal actions">
                  <button type="button" className="terminal-action-btn" aria-label="New terminal" title="New terminal" onClick={() => openKind('terminal', true)}><Plus size={14} /></button>
                  <button type="button" className="terminal-action-btn is-danger" aria-label={`Delete ${active.title}`} title={`Delete ${active.title}`} onClick={() => void closeTab(active)}><Trash2 size={14} /></button>
                </div>
                <TerminalPanel
                  key={active.id}
                  tabKey={active.id}
                  onAttachContext={onAttachContext}
                  root={active.root}
                  queuedCommand={pendingTerminalCmd?.tabId === active.id ? pendingTerminalCmd : null}
                  onMetaChange={meta => applyTerminalMeta(active.id, meta)}
                />
              </div>
            )}
            {open && visible && active?.kind === 'media' && <MediaLibrary key={root} root={root} revision={`${revision}:${fileRevision}`}
              onOpen={path => openFile(path, root)} onAttachImage={onAttachImage} onAttachContext={onAttachContext} onChooseWorkspace={() => void choose()} />}
            {open && visible && active?.kind === 'device' && <DevicePanel key={active.id} onAttachImage={onAttachImage} />}
            {open && visible && active?.kind === 'browser' && <BrowserPanel
              key={active.id}
              tabId={active.id}
              initialUrl={active.url}
              linkKind={active.linkKind}
              navigationRequest={active.navRequest}
              onError={setError}
              onFloat={() => floatBrowser(active.id)}
              onAttachImage={onAttachImage}
              onAttachContext={onAttachContext}
              onStateChange={meta => applyBrowserMeta(active.id, meta)}
              onNavigate={url => applyBrowserMeta(active.id, { url })}
            />}
            {open && visible && active?.kind === 'review' && turnReview && turnReview.conversationId === draftOwner && <TurnReview key={turnReview.turnId} turn={turnReview}
              onSource={onReviewSource && ((turnId, toolId) => { setExpanded(false); onReviewSource(turnId, toolId); })}
              onAttachContext={onAttachContext} onLive={() => setTurnReview(undefined)} />}
            {open && visible && active?.kind === 'review' && (!turnReview || turnReview.conversationId !== draftOwner) && <ReviewPanel key={`${root}:${draftOwner}`} onAttachContext={onAttachContext} root={root} revision={`${revision}:${fileRevision}`} busy={busy} onChoose={() => void choose()} onOpenFile={path => openFile(path, root)} />}
          </Section>
          {active?.kind === 'files' && <div className="file-open-empty"><Files size={32} /><h2>Files</h2>
            {root && recovered.map(path => <button type="button" className="file-open" key={path}
              onClick={() => openFile(path, root)}>Review unsaved edits in {path}</button>)}
            <p>{nativeAvailable ? root ? 'Select a file in the explorer, or create something new.' : 'Choose a workspace to start editing.' : 'Open the desktop application to edit local files.'}</p><div className="editor-empty-actions">{root ? <><button className="file-open" onClick={() => void treeAction('createFile', '', false)}>New file</button><button className="file-open" onClick={() => void treeAction('createDirectory', '', true)}>New folder</button></> : <button className="file-open" disabled={!nativeAvailable || busy} onClick={() => void choose()}>Choose workspace</button>}</div><p className="muted">Ctrl+S save · Ctrl+F find · Ctrl+Z undo</p></div>}
          </div>}
          {tabs.filter(tab => tab.kind === 'sidechat').map(tab => (
            <SideChatTab
              key={tab.id}
              tab={tab}
              active={open && visible && activeId === tab.id}
              context={sideChat}
              queuedQuote={pendingSideChatQuote?.tabId === tab.id ? pendingSideChatQuote : null}
              onUpdateTitle={updateTabTitle}
              onCloseTab={removeSingleTab}
              onRegister={registerSideChatHandle}
            />
          ))}
          {tabs.filter(tab => tab.kind === 'pdf' && tab.doc?.kind === 'pdf' && open && visible && activeId === tab.id).map(tab => {
            const pdfDoc = tab.doc as Extract<SidebarDocumentPayload, { kind: 'pdf' }>;
            return <div key={tab.id} className="editor-tab-content" id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
              <Section name={tab.title}>
                <PdfSidebarViewer
                  title={pdfDoc.title}
                  mediaUrl={pdfDoc.mediaUrl}
                  root={pdfDoc.root}
                  path={pdfDoc.path}
                  bytes={pdfDoc.bytes}
                  active
                />
              </Section>
            </div>;
          })}
          {tabs.filter(tab => tab.kind === 'document' && tab.doc?.kind === 'document' && open && visible && activeId === tab.id).map(tab => {
            const textDoc = tab.doc as Extract<SidebarDocumentPayload, { kind: 'document' }>;
            return <div key={tab.id} className="editor-tab-content" id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
              <Section name={tab.title}>
                <DocumentSidebarViewer
                  doc={textDoc}
                  active
                  workspacePath={root}
                  onOpenFile={openWorkspaceFileFromDoc}
                  onOpenLink={openLinkInSidebar}
                  onFollowUp={onFollowUp}
                  onSelectVersion={version => {
                    if (!textDoc.canvas) return;
                    const picked = textDoc.canvas.versions?.[Math.min(Math.max(1, version), textDoc.canvas.versions.length) - 1];
                    updateTab(tab.id, {
                      title: picked?.title ?? textDoc.title,
                      doc: {
                        ...textDoc,
                        title: picked?.title ?? textDoc.title,
                        content: picked?.code ?? textDoc.content,
                        language: picked?.language ?? textDoc.language,
                        canvas: { ...textDoc.canvas, version },
                      },
                    });
                  }}
                />
              </Section>
            </div>;
          })}
          {tabs.filter(tab => tab.kind === 'image' && tab.doc?.kind === 'image' && tab.doc.mediaUrl && open && visible && activeId === tab.id).map(tab => {
            const imgDoc = tab.doc as Extract<SidebarDocumentPayload, { kind: 'image' }>;
            return <div key={tab.id} className="editor-tab-content" id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
              <Section name={tab.title}>
                <ImageSidebarViewer
                  title={imgDoc.title}
                  src={imgDoc.mediaUrl!}
                  mimeType={imgDoc.mimeType ?? 'image/png'}
                  sizeBytes={imgDoc.bytes}
                  root={imgDoc.root}
                  path={imgDoc.path}
                  active
                  onAttachImage={onAttachImage}
                />
              </Section>
            </div>;
          })}
          {tabs.filter(tab => tab.kind === 'viewer' && tab.path && tab.root && open && visible && activeId === tab.id).map(tab => (
            <div key={tab.id} className="editor-tab-content" id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
              <Section name={tab.title}>
                <UniversalFileViewer
                  root={tab.root!}
                  path={tab.path!}
                  active
                  onOpenFile={(nextPath, line) => openFile(nextPath, tab.root!, line, Date.now())}
                  onOpenLink={openLinkInSidebar}
                  onAttachImage={onAttachImage}
                  onAttachContext={onAttachContext}
                  onCreated={() => setFileRevision(value => value + 1)}
                  onSwitchToEditor={() => updateTab(tab.id, { kind: 'file' })}
                />
              </Section>
            </div>
          ))}
          {tabs.filter(tab => tab.kind === 'file' && tab.path && tab.root && (tab.dirty || (open && visible && activeId === tab.id))).map(tab => <div key={tab.id} className="editor-tab-content" hidden={!open || !visible || activeId !== tab.id} id={`workspace-content-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
            <Section name={tab.title}>
              <FileEditor onAttachContext={onAttachContext} root={tab.root!} path={tab.path!} active={open && visible && activeId === tab.id} focusLine={tab.focusLine} onDirty={value => updateTab(tab.id, { dirty: value })} onSaved={() => setFileRevision(n => n + 1)} register={handle => { if (handle) handles.current.set(tab.id, handle); else handles.current.delete(tab.id); }} requestDialog={requestDialog} onOpenFile={(nextPath, line) => openFile(nextPath, tab.root!, line, Date.now())} onOpenLink={openLinkInSidebar} />
            </Section>
          </div>)}
        </div>
      </div>
    </aside>;

  const floatingPreview = visible && floatingTab ? (
    <Suspense fallback={null}><FloatingBrowserPreview
      tab={floatingTab}
      reloadSeq={floatingReloadSeq}
      onReload={() => setFloatingReloadSeq(n => n + 1)}
      onDock={() => dockBrowser(floatingTab.id)}
      onClose={() => void closeTab(floatingTab)}
      onError={setError}
      onAttachImage={onAttachImage}
      onStateChange={meta => applyBrowserMeta(floatingTab.id, meta)}
    /></Suspense>
  ) : null;

  return <div className="workspace-panel-container">
    {toggleHost !== undefined
      ? (!occupiesTopRight && toggleHost ? createPortal(toggleButton, toggleHost) : null)
      : <div className="panel-toggles" hidden={!visible || open}>{toggleButton}</div>}
    {host ? createPortal(panel, host) : panel}
    {floatingPreview && (floatingHost ? createPortal(floatingPreview, floatingHost) : floatingPreview)}

    {peek && visible && peek.root === root && <Suspense fallback={<p role="status">Opening preview…</p>}><FilePeek key={peek.seq} file={peek} onClose={() => setPeek(undefined)}
      onOpen={() => { setPeek(undefined); openFile(peek.path, peek.root, peek.line, peek.seq); }} /></Suspense>}
    {dialog && <WorkspaceDialog key={dialog.id} options={dialog.options} onResult={result => { dialogPending.current = false; setDialog(null); dialog.resolve(result); }} />}
  </div>;
});
