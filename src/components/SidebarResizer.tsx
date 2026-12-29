import { useEffect, useRef, useState } from 'react';

const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_MAX_WIDTH = 440;
const SIDEBAR_DEFAULT_WIDTH = 260;

function clampSidebarWidth(value: number): number {
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, value)));
}

function readSidebarWidth(): number {
  try {
    return clampSidebarWidth(Number(localStorage.getItem('lmcode-sidebar-width')) || SIDEBAR_DEFAULT_WIDTH);
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

/** The sidebar's edge. It owns the width, which is a variable on the app root. */
export function SidebarResizer() {
  const [width, setWidth] = useState(readSidebarWidth);
  const resizeHandleRef = useRef<HTMLDivElement>(null);
  const resizePointerId = useRef<number | null>(null);
  const resizeOriginLeft = useRef(0);
  const liveWidthRef = useRef(width);
  const pendingWidthRef = useRef<number | null>(null);
  const resizeRafRef = useRef<number | null>(null);

  const sidebarWidthTarget = () =>
    (resizeHandleRef.current?.closest('.app') as HTMLElement | null) ?? document.documentElement;

  useEffect(() => {
    liveWidthRef.current = width;
    sidebarWidthTarget().style.setProperty('--sidebar-width', `${width}px`);
    try {
      localStorage.setItem('lmcode-sidebar-width', String(width));
    } catch {
      // Storage may be full or denied; the in-memory width keeps the sidebar usable.
    }
  }, [width]);

  const finishResize = (commit: boolean) => {
    if (resizeRafRef.current !== null) {
      cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = null;
    }
    if (pendingWidthRef.current !== null) {
      const applied = pendingWidthRef.current;
      pendingWidthRef.current = null;
      if (commit) {
        liveWidthRef.current = applied;
        sidebarWidthTarget().style.setProperty('--sidebar-width', `${applied}px`);
        resizeHandleRef.current?.setAttribute('aria-valuenow', String(applied));
      }
    }
    const wasResizing = resizePointerId.current !== null;
    resizePointerId.current = null;
    document.documentElement.classList.remove('sidebar-resizing');
    if (commit && wasResizing) {
      setWidth(liveWidthRef.current);
    }
  };

  useEffect(() => () => finishResize(false), []);

  return (
    <div
      ref={resizeHandleRef}
      className="sidebar-resize"
      role="separator"
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      tabIndex={0}
      onDoubleClick={() => setWidth(SIDEBAR_DEFAULT_WIDTH)}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        resizePointerId.current = e.pointerId;
        resizeOriginLeft.current = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
        document.documentElement.classList.add('sidebar-resizing');
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events without an active pointer.
        }
      }}
      onPointerMove={e => {
        if (resizePointerId.current !== e.pointerId) return;
        const next = clampSidebarWidth(e.clientX - resizeOriginLeft.current);
        if (next === liveWidthRef.current && pendingWidthRef.current === null) return;
        pendingWidthRef.current = next;
        if (resizeRafRef.current === null) {
          resizeRafRef.current = requestAnimationFrame(() => {
            resizeRafRef.current = null;
            if (pendingWidthRef.current === null) return;
            const applied = pendingWidthRef.current;
            pendingWidthRef.current = null;
            liveWidthRef.current = applied;
            sidebarWidthTarget().style.setProperty('--sidebar-width', `${applied}px`);
            resizeHandleRef.current?.setAttribute('aria-valuenow', String(applied));
          });
        }
      }}
      onPointerUp={e => {
        if (resizePointerId.current !== e.pointerId) return;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        finishResize(true);
      }}
      onPointerCancel={() => finishResize(true)}
      onLostPointerCapture={() => finishResize(true)}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          setWidth(w => clampSidebarWidth(w + (e.key === 'ArrowLeft' ? -10 : 10)));
        }
      }}
    />
  );
}
