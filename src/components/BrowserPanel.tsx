import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  BoxSelect,
  Bug,
  Camera,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Cookie,
  Database,
  Eraser,
  ExternalLink,
  GitPullRequest,
  Globe,
  Laptop,
  Minus,
  Monitor,
  MoreVertical,
  MousePointer2,
  Pencil,
  PictureInPicture2,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Smartphone,
  SquareDashedMousePointer,
  Tablet,
  Trash2,
  X,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ExternalLinkKind } from '../lib/sidebarLinks';
import type { BrowserPageMeta } from '../lib/tabLabels';
import { loadZoom, ZOOM_CHANGE_EVENT } from '../lib/zoom';

// Search engine for address-bar queries: DuckDuckGo (privacy-friendly default,
// consistent with the app's self-hosted/privacy lean).
const SEARCH_URL = 'https://duckduckgo.com/?q=';
const PAGE_ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const DEVICE_PRESETS = [
  { id: 'responsive', label: 'Responsive', width: null, icon: Laptop },
  { id: 'desktop', label: 'Desktop', width: 1280, icon: Monitor },
  { id: 'tablet', label: 'Tablet', width: 768, icon: Tablet },
  { id: 'mobile', label: 'Mobile', width: 390, icon: Smartphone },
] as const;

type DevicePresetId = (typeof DEVICE_PRESETS)[number]['id'];
type AnnotationTool = 'select' | 'region' | 'draw' | 'erase';
type BrowserAppearance = 'system' | 'light' | 'dark';

type AnnotationShape =
  | { id: number; kind: 'select' | 'region'; x: number; y: number; w: number; h: number; label?: string }
  | { id: number; kind: 'draw'; points: { x: number; y: number }[] };

export interface BrowserPanelProps {
  tabId: string;
  initialUrl?: string;
  linkKind?: ExternalLinkKind;
  navigationRequest?: { url: string; seq: number } | null;
  floating?: boolean;
  reloadSeq?: number;
  onNavigate?: (url: string) => void;
  onStateChange?: (meta: BrowserPageMeta) => void;
  onError: (message: string) => void;
  onFloat?: () => void;
  onAttachImage?: (attachment: { name: string; dataUrl: string }) => void;
}

// Tabs share one native layer. Serialize across tabs as well, so a delayed
// show from the previous tab finishes and hides before the next tab appears.
let viewOperation = Promise.resolve();
function enqueueView(action: () => Promise<void>) {
  const next = viewOperation.catch(() => {}).then(action);
  viewOperation = next;
  return next;
}
export function closeBrowserForTab(tabId: string) { return enqueueView(() => api.browserClose(tabId)); }

// ponytail: heuristic classifier for UX only — checked_url in inspector_browser.rs
// is the real http/https boundary, so the loose host regexes below (no octet
// range check, underscores allowed) are fine: bad hosts still get rejected
// server-side and surface through onError.
export function resolveAddress(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'Enter an address or search term.' };
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (!url.hostname || url.username || url.password) return { error: 'Enter an address without embedded credentials.' };
      return { url: trimmed };
    } catch {
      return { error: 'Enter a valid address.' };
    }
  }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== 'file:') return { error: 'Enter a valid local file address.' };
      if (url.username || url.password) return { error: 'Enter an address without embedded credentials.' };
      if (url.hostname && url.hostname.toLowerCase() !== 'localhost') {
        return { error: 'Only local file addresses can be opened.' };
      }
      if (!url.pathname || url.pathname === '/' || url.pathname.endsWith('/')) {
        return { error: 'Choose a local file to preview in the browser.' };
      }
      return { url: url.href };
    } catch {
      return { error: 'Enter a valid local file address.' };
    }
  }
  // Host[:port][/path] shapes run before the scheme rule: 'localhost:3000' and
  // 'example.com:8080' would otherwise look like schemes. Dev convention —
  // loopback/LAN addresses get http, real domains get https.
  if (/^localhost(:\d{1,5})?([/?#].*)?$/i.test(trimmed)
    || /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?([/?#].*)?$/.test(trimmed)
    || /^\[[0-9a-fA-F:]+\](:\d{1,5})?([/?#].*)?$/.test(trimmed)) return { url: `http://${trimmed}` };
  if (/^[\w-]+(\.[\w-]+)*\.[a-zA-Z]{2,}(:\d{1,5})?([/?#].*)?$/.test(trimmed)) return { url: `https://${trimmed}` };
  if (trimmed === 'about:blank') return { url: trimmed };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return { error: 'Only HTTP, HTTPS, and local file addresses can be opened.' };
  return { url: `${SEARCH_URL}${encodeURIComponent(trimmed)}` };
}

function nextPageZoom(current: number, direction: 1 | -1): number {
  if (direction === 1) {
    return PAGE_ZOOM_STEPS.find(step => step > current + 0.001) ?? PAGE_ZOOM_STEPS[PAGE_ZOOM_STEPS.length - 1];
  }
  for (let i = PAGE_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (PAGE_ZOOM_STEPS[i] < current - 0.001) return PAGE_ZOOM_STEPS[i];
  }
  return PAGE_ZOOM_STEPS[0];
}

function hitShape(shape: AnnotationShape, px: number, py: number): boolean {
  if (shape.kind === 'draw') {
    return shape.points.some(pt => Math.hypot(pt.x - px, pt.y - py) <= 0.03);
  }
  const margin = 0.015;
  return px >= shape.x - margin && px <= shape.x + shape.w + margin && py >= shape.y - margin && py <= shape.y + shape.h + margin;
}

function accentColor(): string {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2757ca';
  } catch {
    return '#2757ca';
  }
}

export function BrowserPanel({
  tabId,
  initialUrl = '',
  linkKind = 'browser',
  navigationRequest = null,
  floating = false,
  reloadSeq = 0,
  onNavigate,
  onStateChange,
  onError,
  onFloat,
  onAttachImage,
}: BrowserPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const annotateSeq = useRef(0);
  const navigateRef = useRef(onNavigate);
  const stateChangeRef = useRef(onStateChange);
  const errorRef = useRef(onError);
  const initialUrlRef = useRef(initialUrl);
  navigateRef.current = onNavigate;
  stateChangeRef.current = onStateChange;
  errorRef.current = onError;
  initialUrlRef.current = initialUrl;

  const reportMeta = useCallback((meta: BrowserPageMeta) => {
    if (stateChangeRef.current) {
      stateChangeRef.current(meta);
    } else if (meta.url) {
      navigateRef.current?.(meta.url);
    }
  }, []);

  const [address, setAddress] = useState(initialUrl);
  const [current, setCurrent] = useState(initialUrl);
  const [working, setWorking] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [pageZoom, setPageZoom] = useState(1);
  const [appearance, setAppearance] = useState<BrowserAppearance>('system');
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [deviceBarOpen, setDeviceBarOpen] = useState(false);
  const [devicePreset, setDevicePreset] = useState<DevicePresetId>('responsive');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [annotating, setAnnotating] = useState(false);
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>('select');
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointerActiveRef = useRef(false);
  const readyRef = useRef<(() => Promise<void>) | null>(null);
  const syncLayoutRef = useRef<(() => void) | null>(null);
  const liveRef = useRef(true);
  const annotatingRef = useRef(false);
  annotatingRef.current = annotating;
  const lastReloadSeq = useRef(reloadSeq);
  const lastNavSeq = useRef(0);
  const initialNavDoneRef = useRef<string | null>(null);

  const statusTimerRef = useRef<number | null>(null);
  const flashStatus = useCallback((message: string) => {
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    setStatusNote(message);
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null;
      setStatusNote(currentNote => (currentNote === message ? '' : currentNote));
    }, 2400);
  }, []);
  useEffect(() => () => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (reloadSeq === lastReloadSeq.current) return;
    lastReloadSeq.current = reloadSeq;
    if (nativeAvailable && current) {
      void api.browserReload(tabId).catch(e => onError(errorMessage(e)));
    }
  }, [reloadSeq, tabId, current, onError]);

  useEffect(() => {
    syncLayoutRef.current?.();
  }, [annotating, devicePreset, deviceBarOpen, findOpen]);

  useEffect(() => {
    if (findOpen) findInputRef.current?.focus();
  }, [findOpen]);

  useEffect(() => {
    if (!annotating) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setAnnotating(false);
        setSnapshotUrl(null);
        setDraftShape(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [annotating]);

  useEffect(() => {
    const onDocPointer = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (menu?.open && !menu.contains(event.target as Node)) {
        menu.removeAttribute('open');
        setAppearanceOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocPointer);
    return () => document.removeEventListener('pointerdown', onDocPointer);
  }, []);

  useLayoutEffect(() => {
    if (!nativeAvailable || !hostRef.current) return;
    const host = hostRef.current;
    const startUrl = initialUrlRef.current ?? '';
    liveRef.current = true;
    let cancelled = false;
    let requested = Boolean(startUrl && startUrl !== 'about:blank');
    let pendingInitialNav = Boolean(
      startUrl && startUrl !== 'about:blank' && initialNavDoneRef.current !== `${tabId}:${startUrl}`,
    );
    let urlChecked = !pendingInitialNav;
    let overlayed = false;
    let frame: number | null = null;
    let pending: Promise<void> | null = null;
    let dirty = false;
    let shown = false;
    let created = false;
    let bounds: number[] | null = null;
    const readyWaiters: { resolve: () => void; reject: (error: unknown) => void }[] = [];
    const report = (error: unknown) => {
      readyWaiters.splice(0).forEach(waiter => waiter.reject(error));
      if (!cancelled) errorRef.current(errorMessage(error));
    };
    const syncAddress = (url: string, force = false) => {
      if (force || document.activeElement !== addressInputRef.current) {
        setAddress(url);
      }
    };
    const enqueue = (action: () => Promise<void>) => enqueueView(action);
    const layout = (): Promise<void> => {
      dirty = true;
      if (pending) return pending;
      const next = enqueue(async () => {
        while (dirty && !cancelled && requested) {
          dirty = false;
          const rect = host.getBoundingClientRect();
          const visible = host.checkVisibility?.({ checkVisibilityCSS: true }) ?? host.getClientRects().length > 0;
          const animations: Animation[] = [];
          for (let el: HTMLElement | null = host; el; el = el.parentElement) {
            animations.push(...(el.getAnimations?.() ?? []).filter(animation => animation.playState === 'running' || animation.pending));
          }
          const hidden = overlayed || annotatingRef.current || !visible || rect.width < 1 || rect.height < 1 || animations.length > 0;
          if (hidden) {
            if (shown) { await api.browserHide(tabId); shown = false; bounds = null; }
            if (animations.length) resized();
            continue;
          }
          const zoom = loadZoom();
          const nextBounds = [rect.left * zoom, rect.top * zoom, rect.width * zoom, rect.height * zoom].map(Math.round);
          if (shown && bounds?.every((value, index) => value === nextBounds[index])) continue;
          await api.browserShow(tabId, ...nextBounds as [number, number, number, number]);
          shown = true;
          created = true;
          bounds = nextBounds;
          readyWaiters.splice(0).forEach(waiter => waiter.resolve());
          if (pendingInitialNav && urlChecked && startUrl && startUrl !== 'about:blank') {
            pendingInitialNav = false;
            initialNavDoneRef.current = `${tabId}:${startUrl}`;
            try {
              await api.browserNavigate(tabId, startUrl);
              if (!cancelled) {
                setCurrent(startUrl);
                syncAddress(startUrl, true);
                reportMeta({ url: startUrl, loading: true });
              }
            } catch (navError) {
              if (!cancelled) errorRef.current(errorMessage(navError));
            }
          }
        }
      });
      pending = next;
      const complete = () => { if (pending === next) pending = null; };
      void next.then(complete, complete);
      return next;
    };
    readyRef.current = async () => {
      requested = true;
      await layout();
      if (!cancelled && !created) await new Promise<void>((resolve, reject) => readyWaiters.push({ resolve, reject }));
    };
    const resized = () => {
      if (cancelled || frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        void layout().catch(report);
      });
    };
    syncLayoutRef.current = resized;
    if (requested) resized();
    void api.browserUrl(tabId).then(meta => {
      if (cancelled) return;
      urlChecked = true;
      if (meta.url && meta.url !== 'about:blank') {
        pendingInitialNav = false;
        initialNavDoneRef.current = `${tabId}:${startUrl}`;
        setCurrent(meta.url);
        syncAddress(meta.url);
        reportMeta(meta);
        requested = true;
        resized();
      } else if (pendingInitialNav && startUrl && startUrl !== 'about:blank') {
        requested = true;
        resized();
      }
    }).catch(e => {
      urlChecked = true;
      if (!cancelled) errorRef.current(errorMessage(e));
    });

    const observer = new ResizeObserver(resized);
    observer.observe(host);
    const onScroll = (event: Event) => {
      if (event.target === window || event.target === document || (event.target instanceof Node && event.target.contains(host))) resized();
    };
    window.addEventListener('resize', resized);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener(ZOOM_CHANGE_EVENT, resized);
    const motion = (event: Event) => {
      if (event.target instanceof Element && event.target.contains(host)) resized();
    };
    const motionEvents = ['transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel'];
    motionEvents.forEach(name => document.addEventListener(name, motion, true));
    const OVERLAY_SELECTOR = '.app-menu[open], dialog[open], [role="dialog"], #thread-details-panel, .pv-panel';
    const OVERLAY_MATCH = '.app-menu, dialog, [role="dialog"], #thread-details-panel, .pv-panel';
    let overlayFrame: number | null = null;
    const nodeTouchesOverlay = (node: Node): boolean =>
      node instanceof Element && (node.matches(OVERLAY_MATCH) || node.querySelector(OVERLAY_MATCH) !== null);
    const updateVisibility = () => {
      const next = [...document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)]
        .some(el => el.checkVisibility?.({ checkVisibilityCSS: true }) ?? el.getClientRects().length > 0);
      if (next !== overlayed) {
        overlayed = next;
        void layout().catch(report);
      }
      resized();
    };
    const scheduleVisibility = (records: MutationRecord[]) => {
      const relevant = records.some(record => {
        const target = record.target;
        // Skip high-frequency streaming text/markdown mutations inside the transcript.
        if (target instanceof Element && target.closest('.chat-transcript, .messages, .markdown, .terminal-viewport')) {
          return false;
        }
        if (record.type === 'attributes') {
          return target instanceof Element && (target.matches(OVERLAY_MATCH) || target.contains(host));
        }
        for (let i = 0; i < record.addedNodes.length; i += 1) {
          if (nodeTouchesOverlay(record.addedNodes[i])) return true;
        }
        for (let i = 0; i < record.removedNodes.length; i += 1) {
          if (nodeTouchesOverlay(record.removedNodes[i])) return true;
        }
        return false;
      });
      if (!relevant || overlayFrame !== null || cancelled) return;
      overlayFrame = requestAnimationFrame(() => {
        overlayFrame = null;
        if (!cancelled) updateVisibility();
      });
    };
    const overlays = new MutationObserver(scheduleVisibility);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'hidden', 'class', 'style'] });
    updateVisibility();

    const unlisten = listen<{
      label: string;
      url?: string | null;
      title?: string | null;
      favicon?: string | null;
      loading?: boolean;
    }>('browser-navigated', event => {
      if (cancelled || event.payload.label !== `inspector-browser-${tabId}`) return;
      const { url, title, favicon, loading } = event.payload;
      if (url) {
        setCurrent(url);
        syncAddress(url);
      }
      reportMeta({ url, title, favicon, loading });
    }).catch(e => { if (!cancelled) errorRef.current(errorMessage(e)); return () => {}; });

    return () => {
      cancelled = true;
      liveRef.current = false;
      readyRef.current = null;
      syncLayoutRef.current = null;
      readyWaiters.splice(0).forEach(waiter => waiter.resolve());
      observer.disconnect();
      overlays.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      if (overlayFrame !== null) cancelAnimationFrame(overlayFrame);
      window.removeEventListener('resize', resized);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener(ZOOM_CHANGE_EVENT, resized);
      motionEvents.forEach(name => document.removeEventListener(name, motion, true));
      void unlisten.then(stop => stop());
      void enqueue(() => api.browserHide(tabId)).catch(() => {});
    };
  }, [tabId, reportMeta]);

  useEffect(() => {
    if (!navigationRequest?.seq || navigationRequest.seq === lastNavSeq.current) return;
    lastNavSeq.current = navigationRequest.seq;
    const resolved = resolveAddress(navigationRequest.url);
    if ('error' in resolved) { onError(resolved.error); return; }
    setAddress(resolved.url);
    setCurrent(resolved.url);
    if (!nativeAvailable) return;
    setWorking(true);
    setAnnotating(false);
    setSnapshotUrl(null);
    void (async () => {
      try {
        await readyRef.current?.();
        if (!liveRef.current) return;
        await enqueueView(() => api.browserNavigate(tabId, resolved.url));
        if (!liveRef.current) return;
        setCurrent(resolved.url);
        setAddress(resolved.url);
        reportMeta({ url: resolved.url, loading: resolved.url !== 'about:blank' });
      } catch (e) {
        if (liveRef.current) onError(errorMessage(e));
      } finally {
        if (liveRef.current) setWorking(false);
      }
    })();
  }, [navigationRequest, tabId, onError, reportMeta]);

  async function navigate() {
    const resolved = resolveAddress(address);
    if ('error' in resolved) { onError(resolved.error); return; }
    setWorking(true);
    setAnnotating(false);
    setSnapshotUrl(null);
    try {
      await readyRef.current?.();
      if (!liveRef.current) return;
      await enqueueView(() => api.browserNavigate(tabId, resolved.url));
      if (!liveRef.current) return;
      setCurrent(resolved.url);
      setAddress(resolved.url);
      reportMeta({ url: resolved.url, loading: resolved.url !== 'about:blank' });
    } catch (e) { if (liveRef.current) onError(errorMessage(e)); }
    finally { if (liveRef.current) setWorking(false); }
  }

  function run(action: Promise<unknown>, okNote?: string) {
    void action
      .then(() => { if (okNote && liveRef.current) flashStatus(okNote); })
      .catch(e => { if (liveRef.current) onError(errorMessage(e)); });
  }

  function closeMenu() {
    menuRef.current?.removeAttribute('open');
    setAppearanceOpen(false);
  }

  async function applyPageZoom(next: number) {
    const clamped = Math.max(0.25, Math.min(3, Number(next.toFixed(2))));
    try {
      const applied = await api.browserSetZoom(tabId, clamped);
      if (liveRef.current) setPageZoom(typeof applied === 'number' ? applied : clamped);
    } catch (e) {
      if (liveRef.current) onError(errorMessage(e));
    }
  }

  async function captureScreenshot(attach: boolean): Promise<string | null> {
    if (!current) {
      onError('Open a page first before capturing a screenshot.');
      return null;
    }
    try {
      const { dataUrl } = await api.browserScreenshot(tabId);
      if (!dataUrl?.startsWith('data:image/png;base64,')) {
        throw new Error('Could not capture a valid screenshot.');
      }
      if (attach && liveRef.current) {
        if (onAttachImage) {
          onAttachImage({ name: 'browser-screenshot.png', dataUrl });
          flashStatus('Screenshot attached to chat.');
        } else {
          flashStatus('Screenshot captured.');
        }
      }
      return dataUrl;
    } catch (e) {
      if (liveRef.current) onError(errorMessage(e));
      return null;
    }
  }

  async function toggleAnnotate() {
    if (annotating) {
      setAnnotating(false);
      setSnapshotUrl(null);
      setDraftShape(null);
      return;
    }
    if (!current) {
      onError('Open a page first before annotating.');
      return;
    }
    const captured = await captureScreenshot(false);
    if (!captured || !liveRef.current) return;
    setSnapshotUrl(captured);
    setShapes([]);
    setDraftShape(null);
    setAnnotationTool('select');
    setAnnotating(true);
  }

  function relativePoint(event: React.PointerEvent<HTMLDivElement>) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  function onStagePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const pt = relativePoint(event);
    if (!pt) return;
    pointerActiveRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (annotationTool === 'erase') {
      setShapes(prev => prev.filter(shape => !hitShape(shape, pt.x, pt.y)));
      return;
    }
    drawStartRef.current = pt;
    const id = ++annotateSeq.current;
    if (annotationTool === 'draw') {
      setDraftShape({ id, kind: 'draw', points: [pt] });
    } else {
      setDraftShape({ id, kind: annotationTool, x: pt.x, y: pt.y, w: 0, h: 0 });
    }
  }

  function onStagePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!pointerActiveRef.current) return;
    const pt = relativePoint(event);
    if (!pt) return;
    if (annotationTool === 'erase') {
      setShapes(prev => prev.filter(shape => !hitShape(shape, pt.x, pt.y)));
      return;
    }
    if (annotationTool === 'draw') {
      setDraftShape(prev => {
        if (!prev || prev.kind !== 'draw') return prev;
        const last = prev.points[prev.points.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.004) return prev;
        if (prev.points.length >= 2000) return prev;
        return { ...prev, points: [...prev.points, pt] };
      });
      return;
    }
    const start = drawStartRef.current;
    if (!start) return;
    setDraftShape(prev => (prev && prev.kind !== 'draw'
      ? { ...prev, x: Math.min(start.x, pt.x), y: Math.min(start.y, pt.y), w: Math.abs(pt.x - start.x), h: Math.abs(pt.y - start.y) }
      : prev));
  }

  function onStagePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    drawStartRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!draftShape) return;
    if (draftShape.kind === 'draw') {
      if (draftShape.points.length > 1) setShapes(prev => [...prev, draftShape]);
    } else if (draftShape.w > 0.015 && draftShape.h > 0.015) {
      const regionCount = shapes.filter(s => s.kind === 'region').length + 1;
      setShapes(prev => [...prev, draftShape.kind === 'region' ? { ...draftShape, label: String(regionCount) } : draftShape]);
    } else if (draftShape.kind === 'select') {
      const x = Math.max(0, Math.min(0.84, draftShape.x - 0.08));
      const y = Math.max(0, Math.min(0.88, draftShape.y - 0.06));
      setShapes(prev => [...prev, { ...draftShape, x, y, w: 0.16, h: 0.12 }]);
    }
    setDraftShape(null);
  }

  async function attachAnnotatedSnapshot() {
    if (!snapshotUrl) return;
    try {
      const img = new Image();
      img.src = snapshotUrl;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not render annotated preview.'));
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 1280;
      canvas.height = img.naturalHeight || 720;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas export is unavailable.');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const color = accentColor();
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 360));
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const shape of shapes) {
        if (shape.kind === 'draw') {
          if (shape.points.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(shape.points[0].x * canvas.width, shape.points[0].y * canvas.height);
          for (let i = 1; i < shape.points.length; i += 1) {
            ctx.lineTo(shape.points[i].x * canvas.width, shape.points[i].y * canvas.height);
          }
          ctx.stroke();
        } else {
          const sx = shape.x * canvas.width;
          const sy = shape.y * canvas.height;
          const sw = shape.w * canvas.width;
          const sh = shape.h * canvas.height;
          ctx.save();
          ctx.globalAlpha = 0.12;
          ctx.fillRect(sx, sy, sw, sh);
          ctx.restore();
          ctx.strokeRect(sx, sy, sw, sh);
          if (shape.kind === 'region' && shape.label) {
            const badge = 24;
            ctx.fillRect(sx, Math.max(0, sy - badge), badge, badge);
            ctx.fillStyle = '#ffffff';
            ctx.font = '600 13px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(shape.label, sx + badge / 2, Math.max(0, sy - badge) + badge / 2);
            ctx.fillStyle = color;
          }
        }
      }
      const dataUrl = canvas.toDataURL('image/png');
      onAttachImage?.({ name: 'browser-annotation.png', dataUrl });
      flashStatus('Annotated preview attached to chat.');
      setAnnotating(false);
      setSnapshotUrl(null);
      setDraftShape(null);
    } catch (e) {
      if (liveRef.current) onError(errorMessage(e));
    }
  }

  function closeFind() {
    setFindOpen(false);
    setFindQuery('');
    if (nativeAvailable && current) {
      void api.browserFind(tabId, '', 'clear').catch(() => {});
    }
  }

  function runFind(direction: 'next' | 'prev') {
    if (!nativeAvailable || !current) return;
    void api.browserFind(tabId, findQuery, direction).catch(e => onError(errorMessage(e)));
  }

  const activePreset = DEVICE_PRESETS.find(item => item.id === devicePreset) ?? DEVICE_PRESETS[0];
  const allShapes = draftShape ? [...shapes, draftShape] : shapes;
  const isLocalFile = /^file:/i.test(current);

  const EmptyIcon = linkKind === 'pr' ? GitPullRequest : linkKind === 'issue' ? CircleDot : Globe;
  const fallbackTitle = linkKind === 'pr'
    ? 'Pull request preview'
    : linkKind === 'issue'
      ? 'Issue preview'
      : 'No preview yet';

  if (!nativeAvailable) {
    if (floating) {
      return (
        <div className="browser-floating-fallback">
          <EmptyIcon size={20} />
          <span>{current || 'Browser preview requires the desktop app.'}</span>
          {current && <button type="button" className="file-open" onClick={() => window.open(current, '_blank', 'noopener,noreferrer')}>Open</button>}
        </div>
      );
    }
    return <form className="panel-browser" onSubmit={event => {
      event.preventDefault();
      const resolved = resolveAddress(address);
      if ('error' in resolved) { onError(resolved.error); return; }
      if (/^file:/i.test(resolved.url)) { onError('Local file preview requires the desktop app.'); return; }
      window.open(resolved.url, '_blank', 'noopener,noreferrer');
    }}>
      <div className="browser-empty-icon"><EmptyIcon size={22} /></div>
      <h2>{current ? fallbackTitle : 'No preview yet'}</h2>
      <p className="muted">The embedded browser needs the desktop application; preview opens a new window instead.</p>
      <label htmlFor={`panel-browser-url-${tabId}`}>Website address</label>
      <input id={`panel-browser-url-${tabId}`} placeholder="Search or enter URL" value={address} onChange={event => setAddress(event.target.value)} required />
      <div className="browser-fallback-actions">
        <button className="primary">Open in browser</button>
        {onFloat && <button type="button" className="secondary" onClick={onFloat}><PictureInPicture2 size={14} />Float preview</button>}
      </div>
    </form>;
  }

  if (floating) {
    return (
      <div className="browser-shell browser-shell-floating" data-browser-appearance={appearance}>
        <div className="browser-host browser-host-floating" ref={hostRef}>
          {!current && (
            <div className="browser-start browser-start-compact">
              <div className="browser-empty-icon"><Globe size={18} /></div>
              <p>No preview yet</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  return <div className="browser-shell" data-browser-appearance={appearance}>
    <div className="browser-toolbar">
      <div className="browser-nav-group">
        <button type="button" className="icon-button" aria-label="Back" title="Back" disabled={!current} onClick={() => run(api.browserGoBack(tabId))}><ArrowLeft size={15} /></button>
        <button type="button" className="icon-button" aria-label="Forward" title="Forward" disabled={!current} onClick={() => run(api.browserGoForward(tabId))}><ArrowRight size={15} /></button>
        <button type="button" className="icon-button" aria-label="Reload" title="Reload" disabled={!current} onClick={() => run(api.browserReload(tabId))}><RotateCw size={14} /></button>
      </div>
      <form className="browser-address-form" onSubmit={event => { event.preventDefault(); void navigate(); }}>
        <input
          ref={addressInputRef}
          aria-label="Address"
          placeholder="Search or enter URL"
          value={address}
          onChange={event => setAddress(event.target.value)}
          disabled={working}
          required
        />
      </form>
      <div className="browser-tool-group">
        <button
          type="button"
          className={`icon-button ${annotating ? 'is-active' : ''}`}
          aria-label="Annotate preview"
          aria-pressed={annotating}
          title="Annotate elements, regions, and drawings"
          disabled={!current}
          onClick={() => void toggleAnnotate()}
        >
          <SquareDashedMousePointer size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Capture screenshot"
          title="Capture screenshot and attach to chat"
          disabled={!current}
          onClick={() => void captureScreenshot(true)}
        >
          <Camera size={15} />
        </button>
        {onFloat && (
          <button
            type="button"
            className="icon-button"
            aria-label="Float preview over chat"
            title="Float preview over chat"
            onClick={onFloat}
          >
            <PictureInPicture2 size={15} />
          </button>
        )}
        <details ref={menuRef} className="app-menu browser-more-menu" name="application-menu">
          <summary className="icon-button" aria-label="More browser actions" title="More browser actions">
            <MoreVertical size={15} />
          </summary>
          <div className="browser-menu-popover" role="menu" aria-label="Browser actions">
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); setFindOpen(true); }}>
              <Search size={14} /><span>Find on page</span><kbd>Ctrl+F</kbd>
            </button>
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); run(api.browserHardReload(tabId), 'Hard reloaded page.'); }}>
              <RotateCw size={14} /><span>Hard reload</span>
            </button>
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); run(api.browserOpenDevtools(tabId)); }}>
              <Bug size={14} /><span>Open DevTools</span>
            </button>
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); run(api.browserOpenWindow(tabId, current)); }}>
              <AppWindow size={14} /><span>Open separate preview window</span>
            </button>
            <button type="button" role="menuitem" onClick={() => { closeMenu(); setDeviceBarOpen(v => !v); }}>
              <Monitor size={14} /><span>{deviceBarOpen ? 'Hide device toolbar' : 'Show device toolbar'}</span>
            </button>
            <button type="button" role="menuitem" className="browser-menu-submenu-trigger" aria-expanded={appearanceOpen} onClick={() => setAppearanceOpen(v => !v)}>
              <Laptop size={14} /><span>Appearance</span><ChevronRight size={13} className="browser-menu-chevron" />
            </button>
            {appearanceOpen && (
              <div className="browser-menu-sublist" role="group" aria-label="Preview appearance">
                {(['system', 'light', 'dark'] as const).map(option => (
                  <button key={option} type="button" role="menuitemradio" aria-checked={appearance === option} onClick={() => { setAppearance(option); closeMenu(); }}>
                    <span>{option[0].toUpperCase() + option.slice(1)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="browser-menu-divider" role="separator" />
            <div className="browser-menu-zoom-row" role="group" aria-label="Page zoom">
              <span>Zoom</span>
              <div className="browser-menu-zoom-controls">
                <button type="button" aria-label="Zoom out page" disabled={!current || pageZoom <= 0.5} onClick={() => void applyPageZoom(nextPageZoom(pageZoom, -1))}><Minus size={12} /></button>
                <span className="browser-zoom-value">{Math.round(pageZoom * 100)}%</span>
                <button type="button" aria-label="Zoom in page" disabled={!current || pageZoom >= 3} onClick={() => void applyPageZoom(nextPageZoom(pageZoom, 1))}><Plus size={12} /></button>
                <button type="button" aria-label="Reset page zoom" disabled={!current || Math.abs(pageZoom - 1) < 0.001} onClick={() => void applyPageZoom(1)}><RotateCcw size={12} /></button>
              </div>
            </div>
            <div className="browser-menu-divider" role="separator" />
            <div className="browser-menu-meta">Profile: Default</div>
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); run(api.browserClearCookies(tabId), 'Cleared cookies.'); }}>
              <Cookie size={14} /><span>Clear cookies</span>
            </button>
            <button type="button" role="menuitem" disabled={!current} onClick={() => { closeMenu(); run(api.browserClearCache(tabId), 'Cleared cache.'); }}>
              <Database size={14} /><span>Clear cache</span>
            </button>
            <button type="button" role="menuitem" disabled={!current || isLocalFile} title={isLocalFile ? 'Not available for local files' : undefined} onClick={() => { closeMenu(); run(openUrl(current)); }}>
              <ExternalLink size={14} /><span>Open in system browser</span>
            </button>
          </div>
        </details>
      </div>
    </div>

    {findOpen && (
      <form className="browser-find-bar" onSubmit={event => { event.preventDefault(); runFind('next'); }}>
        <Search size={13} aria-hidden="true" />
        <input
          ref={findInputRef}
          aria-label="Find on page"
          placeholder="Find on page"
          value={findQuery}
          onChange={event => {
            setFindQuery(event.target.value);
            if (nativeAvailable && current) {
              void api.browserFind(tabId, event.target.value, event.target.value ? 'next' : 'clear').catch(() => {});
            }
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              closeFind();
            }
          }}
        />
        <button type="button" className="icon-button" aria-label="Previous match" onClick={() => runFind('prev')}><ChevronUp size={14} /></button>
        <button type="button" className="icon-button" aria-label="Next match" onClick={() => runFind('next')}><ChevronDown size={14} /></button>
        <button type="button" className="icon-button" aria-label="Close find bar" onClick={closeFind}><X size={14} /></button>
      </form>
    )}

    {deviceBarOpen && (
      <div className="browser-device-bar" role="toolbar" aria-label="Device viewport">
        {DEVICE_PRESETS.map(preset => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.id}
              type="button"
              className={devicePreset === preset.id ? 'active' : ''}
              aria-pressed={devicePreset === preset.id}
              onClick={() => setDevicePreset(preset.id)}
            >
              <Icon size={13} />
              <span>{preset.label}{preset.width ? ` ${preset.width}` : ''}</span>
            </button>
          );
        })}
      </div>
    )}

    {statusNote && <div className="browser-status-toast" role="status">{statusNote}</div>}

    <div className={`browser-stage ${devicePreset !== 'responsive' ? 'is-device-framed' : ''}`}>
      <div
        className="browser-host"
        ref={hostRef}
        style={activePreset.width ? { width: '100%', maxWidth: `${activePreset.width}px` } : undefined}
      >
        {!current && !annotating && (
          <div className="browser-start">
            <div className="browser-empty-icon"><Globe size={22} /></div>
            <h2>No preview yet</h2>
            <p>Type a URL or search term above. Use the preview button to float it over chat.</p>
          </div>
        )}
      </div>

      {annotating && snapshotUrl && (
        <div className="browser-annotate-overlay" aria-label="Annotation mode">
          <div className="browser-annotate-toolbar" role="toolbar" aria-label="Annotation tools">
            {([
              ['select', 'Select', MousePointer2],
              ['region', 'Region', BoxSelect],
              ['draw', 'Draw', Pencil],
              ['erase', 'Erase', Eraser],
            ] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                className={annotationTool === id ? 'active' : ''}
                aria-pressed={annotationTool === id}
                onClick={() => setAnnotationTool(id)}
              >
                <Icon size={13} />
                <span>{label}</span>
              </button>
            ))}
            <span className="browser-annotate-divider" aria-hidden="true" />
            <button type="button" aria-label="Clear annotations" title="Clear annotations" disabled={!shapes.length} onClick={() => setShapes([])}><Trash2 size={13} /></button>
            {onAttachImage && (
              <button type="button" className="browser-annotate-attach" onClick={() => void attachAnnotatedSnapshot()}>Attach</button>
            )}
            <button type="button" aria-label="Done annotating" title="Done (Esc)" onClick={() => { setAnnotating(false); setSnapshotUrl(null); setDraftShape(null); }}><X size={14} /></button>
          </div>

          <div
            ref={stageRef}
            className={`browser-annotate-stage tool-${annotationTool}`}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
          >
            <img src={snapshotUrl} alt="Page snapshot for annotation" draggable={false} />
            <svg className="browser-annotate-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {allShapes.map(shape => {
                if (shape.kind === 'draw') {
                  const d = shape.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x * 100} ${pt.y * 100}`).join(' ');
                  return <path key={shape.id} d={d} className="browser-annotate-stroke" vectorEffect="non-scaling-stroke" />;
                }
                return (
                  <rect
                    key={shape.id}
                    x={shape.x * 100}
                    y={shape.y * 100}
                    width={shape.w * 100}
                    height={shape.h * 100}
                    className={`browser-annotate-box kind-${shape.kind}`}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </svg>
            {allShapes.map(shape => (
              shape.kind === 'region' && shape.label ? (
                <span
                  key={`label-${shape.id}`}
                  className="browser-annotate-label-badge"
                  style={{ left: `${shape.x * 100}%`, top: `${shape.y * 100}%` }}
                  aria-hidden="true"
                >
                  {shape.label}
                </span>
              ) : null
            ))}
          </div>
        </div>
      )}
    </div>
  </div>;
}
