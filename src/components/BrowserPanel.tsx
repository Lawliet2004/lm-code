import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  ArrowLeft,
  ArrowRight,
  BoxSelect,
  Camera,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Eraser,
  GitPullRequest,
  Globe,
  MousePointer2,
  MousePointerClick,
  Pencil,
  PictureInPicture2,
  RotateCw,
  Search,
  SquareDashedMousePointer,
  Trash2,
  X,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { browserSettings, browserView, fitDevice, forgetBrowserView, keepBrowserView, PRIVATE, searchAddress, type BrowserView } from '../lib/browserSettings';
import { remember } from '../lib/browserHistory';
import type { AttachContext } from '../lib/quotes';
import { BrowserAddress } from './BrowserAddress';
import { BrowserDeviceBar, BrowserMenu } from './BrowserMenu';
import { BrowserPick } from './BrowserPick';
import { RecordingPill, RecordingSaved, useBrowserRecording } from './BrowserRecording';
import { DevServers } from './DevServers';
import type { ExternalLinkKind } from '../lib/sidebarLinks';
import type { BrowserPageMeta } from '../lib/tabLabels';
import { loadZoom, ZOOM_CHANGE_EVENT } from '../lib/zoom';

/** The space around a device, both sides together. */
const FRAME = 24;
type AnnotationTool = 'select' | 'region' | 'draw' | 'erase';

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
  onAttachContext?: AttachContext;
}

// Tabs share one native layer. Serialize across tabs as well, so a delayed
// show from the previous tab finishes and hides before the next tab appears.
let viewOperation = Promise.resolve();
function enqueueView(action: () => Promise<void>) {
  const next = viewOperation.catch(() => {}).then(action);
  viewOperation = next;
  return next;
}
export function closeBrowserForTab(tabId: string) { forgetBrowserView(tabId); return enqueueView(() => api.browserClose(tabId)); }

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
  return { url: searchAddress(trimmed) };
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
  onAttachContext,
}: BrowserPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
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
    if (meta.url && meta.title && viewRef.current.profile !== PRIVATE && browserSettings().suggest) remember(meta.url, meta.title);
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
  const [view, setView] = useState(() => browserView(tabId));
  const viewRef = useRef(view);
  viewRef.current = view;
  const [room, setRoom] = useState({ width: 0, height: 0 });
  /** Counts the native views this tab has had, so each one gets its zoom. */
  const [made, setMade] = useState(0);
  const [deviceBarOpen, setDeviceBarOpen] = useState(view.device !== 'fit');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [annotating, setAnnotating] = useState(false);
  const [picking, setPicking] = useState(false);
  const recording = useBrowserRecording(tabId, onError);
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>('select');
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointerActiveRef = useRef(false);
  const readyRef = useRef<(() => Promise<void>) | null>(null);
  const syncLayoutRef = useRef<(() => void) | null>(null);
  const reopenRef = useRef<(() => void) | null>(null);
  const currentRef = useRef(current);
  currentRef.current = current;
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
  }, [annotating, view, room, deviceBarOpen, findOpen]);

  const changeView = useCallback((values: Partial<BrowserView>) => {
    const next = { ...viewRef.current, ...values };
    viewRef.current = next;
    keepBrowserView(tabId, next);
    setView(next);
  }, [tabId]);
  // A device larger than the panel is drawn smaller. The page still sees its real size.
  const scale = floating ? 1 : fitDevice(view, { width: room.width - FRAME, height: room.height - FRAME });
  const drawn = Math.round(view.width * scale);
  // From the drawn size, so the page gets exactly the width it was given.
  const zoom = Math.round(view.zoom * (view.width && !floating ? drawn / view.width : 1) * 1e5) / 1e5;
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const measure = () => setRoom(old => { const next = { width: area.clientWidth, height: area.clientHeight }; return old.width === next.width && old.height === next.height ? old : next; });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(area);
    return () => watch.disconnect();
  }, []);
  const zoomed = useRef({ made: 0, zoom: 1 });
  useEffect(() => {
    if (!nativeAvailable || !made || (zoomed.current.made === made && zoomed.current.zoom === zoom) || (zoomed.current.made !== made && zoom === 1)) return;
    zoomed.current = { made, zoom };
    void api.browserSetZoom(tabId, zoom).catch(e => { if (liveRef.current) errorRef.current(errorMessage(e)); });
  }, [made, zoom, tabId]);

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
          const { profile, scheme } = viewRef.current;
          await api.browserShow(tabId, ...nextBounds as [number, number, number, number], ...(created || (!profile && scheme === 'system') ? [] : [{ profile, scheme }] as const));
          shown = true;
          if (!created) { created = true; if (!cancelled) setMade(count => count + 1); }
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
      // An open page keeps the profile it was made with.
      if (meta.url && meta.profile !== undefined && meta.profile !== viewRef.current.profile) changeView({ profile: meta.profile });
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
    // The page is a layer above the whole window, so whatever has to be seen over it hides it.
    const OVERLAY_SELECTOR = '.app-menu[open], dialog[open], [role="dialog"], #thread-details-panel, .pv-panel, .ui-popover';
    const OVERLAY_MATCH = '.app-menu, dialog, [role="dialog"], #thread-details-panel, .pv-panel, .ui-popover';
    /** A small menu matters only where it covers the page. */
    const covers = (el: HTMLElement) => {
      if (!(el.checkVisibility?.({ checkVisibilityCSS: true }) ?? el.getClientRects().length > 0)) return false;
      if (!el.matches('.ui-popover')) return true;
      const a = el.getBoundingClientRect(), b = host.getBoundingClientRect();
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    };
    let overlayFrame: number | null = null;
    const nodeTouchesOverlay = (node: Node): boolean =>
      node instanceof Element && (node.matches(OVERLAY_MATCH) || node.querySelector(OVERLAY_MATCH) !== null);
    const updateVisibility = () => {
      const next = [...document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)].some(covers);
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
    // Its profile was cleared or changed, so the page starts over with nothing remembered.
    const unreset = listen<string>('browser-reset', event => { if (!cancelled && event.payload === `inspector-browser-${tabId}`) reopen(); }).catch(() => () => {});
    const reopen = () => {
      shown = false; created = false; bounds = null; urlChecked = true;
      const url = currentRef.current;
      if (!url || url === 'about:blank') return;
      void readyRef.current?.().then(() => enqueue(() => api.browserNavigate(tabId, url))).catch(report);
    };
    reopenRef.current = reopen;

    return () => {
      cancelled = true;
      reopenRef.current = null;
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
      void unreset.then(stop => stop());
      void enqueue(() => api.browserHide(tabId)).catch(() => {});
    };
  }, [tabId, reportMeta, changeView]);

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
    setPicking(false);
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

  async function navigate(to = address) {
    const resolved = resolveAddress(to);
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

  function chooseScheme(scheme: BrowserView['scheme']) {
    changeView({ scheme });
    if (made) run(api.browserSetScheme(tabId, scheme));
  }
  async function chooseProfile(profile: string) {
    if (profile === view.profile) return;
    changeView({ profile });
    if (!made && !current) return;
    // A page cannot change its profile, so it is opened again in the other one.
    try { await enqueueView(() => api.browserClose(tabId)); reopenRef.current?.(); } catch (e) { onError(errorMessage(e)); }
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
    setPicking(false);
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
      <div className="browser-shell browser-shell-floating">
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

  return <div className="browser-shell">
    <div className="browser-toolbar">
      <div className="browser-nav-group">
        <button type="button" className="icon-button" aria-label="Back" title="Back" disabled={!current} onClick={() => run(api.browserGoBack(tabId))}><ArrowLeft size={15} /></button>
        <button type="button" className="icon-button" aria-label="Forward" title="Forward" disabled={!current} onClick={() => run(api.browserGoForward(tabId))}><ArrowRight size={15} /></button>
        <button type="button" className="icon-button" aria-label="Reload" title="Reload" disabled={!current} onClick={() => run(api.browserReload(tabId))}><RotateCw size={14} /></button>
      </div>
      <BrowserAddress inputRef={addressInputRef} value={address} disabled={working} onChange={setAddress} onGo={to => void navigate(to)} />
      <div className="browser-tool-group">
        {recording.here && <RecordingPill since={recording.here.since} busy={recording.busy} onStop={() => void recording.stop()} />}
        {onAttachContext && <button
          type="button"
          className={`icon-button ${picking ? 'is-active' : ''}`}
          aria-label="Pick an element"
          aria-pressed={picking}
          title="Pick an element for your message"
          disabled={!current || annotating}
          onClick={() => setPicking(!picking)}
        >
          <MousePointerClick size={15} />
        </button>}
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
        <BrowserMenu view={view} open={!!current} local={isLocalFile} deviceBar={deviceBarOpen}
          recording={recording.here ? 'here' : recording.elsewhere ? 'elsewhere' : undefined} onRecord={() => void (recording.here ? recording.stop() : recording.start())}
          onFind={() => setFindOpen(true)}
          onReload={() => run(api.browserHardReload(tabId), 'Loaded again without the cache.')}
          onDevtools={() => run(api.browserOpenDevtools(tabId))}
          onWindow={() => run(api.browserOpenWindow(tabId, current))}
          onSystem={() => run(openUrl(current))}
          onDeviceBar={() => { if (deviceBarOpen) changeView({ device: 'fit', width: 0, height: 0 }); setDeviceBarOpen(!deviceBarOpen); }}
          onZoom={next => changeView({ zoom: next })}
          onScheme={chooseScheme}
          onProfile={profile => void chooseProfile(profile)}
          onClear={what => run(what === 'cookies' ? api.browserClearCookies(tabId) : api.browserClearCache(tabId), what === 'cookies' ? 'Cookies cleared. Load the page again.' : 'Cache cleared.')} />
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

    {deviceBarOpen && <BrowserDeviceBar view={view} scale={scale} onChange={changeView} onClose={() => { changeView({ device: 'fit', width: 0, height: 0 }); setDeviceBarOpen(false); }} />}

    {picking && onAttachContext && <BrowserPick tabId={tabId} url={current} onAttachContext={onAttachContext} onAttachImage={onAttachImage} onError={onError} onDone={note => { setPicking(false); if (note) flashStatus(note); }} />}
    {recording.saved && !recording.here && <RecordingSaved saved={recording.saved} onClose={recording.dismiss} onError={onError} onAttachImage={onAttachImage} />}

    {statusNote && <div className="browser-status-toast" role="status">{statusNote}</div>}

    <div className={`browser-stage ${view.width ? 'is-device-framed' : ''}`} ref={areaRef}>
      <div
        className="browser-host"
        ref={hostRef}
        style={view.width ? { flex: 'none', width: drawn, height: Math.round(view.height * scale) } : undefined}
      >
        {!current && !annotating && (
          <div className="browser-start">
            <div className="browser-empty-icon"><Globe size={22} /></div>
            <h2>No preview yet</h2>
            <p>Type a URL or search term above. Use the preview button to float it over chat.</p>
            <DevServers onOpen={url => { setAddress(url); void navigate(url); }} />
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
