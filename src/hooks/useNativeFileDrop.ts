import { useEffect, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { nativeAvailable } from '../lib/api';
import { isFileDrag } from '../lib/attachments';
import type { DropZone } from '../lib/dropTargets';

export interface ResolvedDropTarget {
  zone: DropZone;
  element: HTMLElement | null;
}

export interface NativeDropState {
  activeZone: DropZone | null;
  itemCount: number;
}

const VALID_ZONES = new Set<DropZone>(['chat', 'sidebar', 'sidechat']);

function isDropZone(value: string | undefined): value is DropZone {
  return value !== undefined && VALID_ZONES.has(value as DropZone);
}

/**
 * Convert a Tauri DragDropEvent position into CSS viewport coordinates.
 * On Linux (GTK3 / WebKitGTK), wry forwards widget-logical pixels without scaling,
 * whereas Windows and macOS report physical pixels.
 */
export function toLogicalPoint(position: { x: number; y: number }): { x: number; y: number } {
  const isLinux = typeof navigator !== 'undefined' && /\bLinux\b/i.test(navigator.userAgent);
  const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  if (isLinux) {
    // Guard against future wry versions emitting physical pixels on HiDPI Linux.
    if (dpr > 1 && (position.x > window.innerWidth + 2 || position.y > window.innerHeight + 2)) {
      return { x: position.x / dpr, y: position.y / dpr };
    }
    return { x: position.x, y: position.y };
  }
  return { x: position.x / dpr, y: position.y / dpr };
}

export function resolveDropTarget(position?: { x: number; y: number } | null): ResolvedDropTarget {
  if (typeof document === 'undefined' || !position) {
    return { zone: 'chat', element: null };
  }
  const { x, y } = toLogicalPoint(position);
  const stack =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : typeof document.elementFromPoint === 'function'
        ? (() => {
            const single = document.elementFromPoint(x, y);
            return single ? [single] : [];
          })()
        : [];

  for (const node of stack) {
    if (!(node instanceof HTMLElement)) continue;
    const zoneEl = node.closest<HTMLElement>('[data-drop-zone]');
    if (!zoneEl) continue;
    const zone = zoneEl.dataset.dropZone;
    if (isDropZone(zone)) {
      const style = window.getComputedStyle(zoneEl);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        return { zone, element: zoneEl };
      }
    }
  }

  // Fallback: inspect visible drop zones by bounding rect in priority order.
  const zones = Array.from(document.querySelectorAll<HTMLElement>('[data-drop-zone]'));
  const ordered = zones.sort((a, b) => {
    const rank = (el: HTMLElement) => (el.dataset.dropZone === 'sidechat' ? 0 : el.dataset.dropZone === 'sidebar' ? 1 : 2);
    return rank(a) - rank(b);
  });
  for (const el of ordered) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      const zone = el.dataset.dropZone;
      if (isDropZone(zone)) return { zone, element: el };
    }
  }

  return { zone: 'chat', element: null };
}

export function useNativeFileDrop(
  onDropPaths: (paths: string[], target: ResolvedDropTarget) => Promise<void> | void,
): NativeDropState {
  const callbackRef = useRef(onDropPaths);
  callbackRef.current = onDropPaths;
  const [state, setState] = useState<NativeDropState>({ activeZone: null, itemCount: 0 });
  const itemCountRef = useRef(0);
  const activeSidechatEl = useRef<HTMLElement | null>(null);

  const setActiveSidechatHighlight = (el: HTMLElement | null) => {
    if (activeSidechatEl.current && activeSidechatEl.current !== el) {
      activeSidechatEl.current.removeAttribute('data-drop-active');
    }
    if (el) {
      el.setAttribute('data-drop-active', 'true');
    }
    activeSidechatEl.current = el;
  };

  // Prevent missing a drop target in browser/HTML5 drags from navigating the webview away.
  useEffect(() => {
    const handleWindowDragOver = (event: DragEvent) => {
      if (!isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
    };
    const handleWindowDrop = (event: DragEvent) => {
      if (!isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
    };
    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('drop', handleWindowDrop);
    return () => {
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('drop', handleWindowDrop);
    };
  }, []);

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    try {
      const webview = getCurrentWebview();
      void webview
        .onDragDropEvent(event => {
          if (disposed) return;
          const payload = event.payload;
          if (payload.type === 'enter') {
            const count = payload.paths?.length ?? 0;
            itemCountRef.current = count;
            const target = resolveDropTarget(payload.position);
            setActiveSidechatHighlight(target.zone === 'sidechat' ? target.element : null);
            setState({ activeZone: target.zone, itemCount: count });
          } else if (payload.type === 'over') {
            const target = resolveDropTarget(payload.position);
            setActiveSidechatHighlight(target.zone === 'sidechat' ? target.element : null);
            setState(current =>
              current.activeZone === target.zone && current.itemCount === itemCountRef.current
                ? current
                : { activeZone: target.zone, itemCount: itemCountRef.current },
            );
          } else if (payload.type === 'leave') {
            itemCountRef.current = 0;
            setActiveSidechatHighlight(null);
            setState({ activeZone: null, itemCount: 0 });
          } else if (payload.type === 'drop') {
            const paths = payload.paths ?? [];
            const target = resolveDropTarget(payload.position);
            itemCountRef.current = 0;
            setActiveSidechatHighlight(null);
            setState({ activeZone: null, itemCount: 0 });
            if (paths.length) {
              void callbackRef.current(paths, target);
            }
          }
        })
        .then(stop => {
          if (disposed) stop();
          else unlisten = stop;
        })
        .catch(() => {
          // Ignore when drag-drop listener cannot bind in non-desktop environments.
        });
    } catch {
      // Ignore when webview internals are absent (e.g. mocked tests or browser preview).
    }

    return () => {
      disposed = true;
      setActiveSidechatHighlight(null);
      unlisten?.();
    };
  }, []);

  return state;
}
