import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyWebviewZoom,
  clampZoom,
  DEFAULT_ZOOM,
  loadZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomIn,
  nextZoomOut,
  normalizeWheelDeltaY,
  saveZoom,
  zoomActionFromKeyEvent,
  ZOOM_STORAGE_KEY,
} from '../lib/zoom';

const WHEEL_IDLE_RESET_MS = 180;
const DISCRETE_WHEEL_DELTA_PX = 25;
const PINCH_ACCUM_THRESHOLD_PX = 40;

export function useZoom({ nativeAvailable }: { nativeAvailable: boolean }) {
  const [zoom, setZoom] = useState<number>(loadZoom);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const lastAppliedRef = useRef(DEFAULT_ZOOM);

  const commitZoom = useCallback((compute: number | ((current: number) => number)) => {
    setZoom(current => {
      const next = clampZoom(typeof compute === 'function' ? compute(current) : compute);
      zoomRef.current = next;
      saveZoom(next);
      return next;
    });
  }, []);

  const zoomIn = useCallback(() => {
    commitZoom(nextZoomIn);
  }, [commitZoom]);

  const zoomOut = useCallback(() => {
    commitZoom(nextZoomOut);
  }, [commitZoom]);

  const resetZoom = useCallback(() => {
    commitZoom(DEFAULT_ZOOM);
  }, [commitZoom]);

  useEffect(() => {
    // Skip IPC when zoom already matches the last applied level (including initial 100%).
    if (lastAppliedRef.current === zoom) return;
    lastAppliedRef.current = zoom;
    void applyWebviewZoom(zoom, nativeAvailable);
  }, [zoom, nativeAvailable]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === ZOOM_STORAGE_KEY || event.key === null) {
        const next = loadZoom();
        zoomRef.current = next;
        setZoom(next);
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  useEffect(() => {
    // In browser preview mode, let the host browser handle native Ctrl/Cmd zoom shortcuts and Ctrl+wheel.
    if (!nativeAvailable) return;

    function onKeyDown(event: KeyboardEvent) {
      const action = zoomActionFromKeyEvent(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'in') zoomIn();
      else if (action === 'out') zoomOut();
      else resetZoom();
    }

    let wheelAccum = 0;
    let lastEventTime = 0;
    let lastStepTime = 0;

    function onWheel(event: WheelEvent) {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const delta = normalizeWheelDeltaY(event);
      if (!Number.isFinite(delta) || delta === 0) return;

      event.preventDefault();

      const now = event.timeStamp || Date.now();
      if (
        now - lastEventTime > WHEEL_IDLE_RESET_MS ||
        (wheelAccum !== 0 && Math.sign(delta) !== Math.sign(wheelAccum))
      ) {
        wheelAccum = 0;
      }
      lastEventTime = now;

      const isDiscreteStep =
        Math.abs(delta) >= DISCRETE_WHEEL_DELTA_PX ||
        lastStepTime === 0 ||
        now - lastStepTime > WHEEL_IDLE_RESET_MS;

      if (isDiscreteStep) {
        wheelAccum = 0;
        lastStepTime = now;
        if (delta < 0) zoomIn();
        else zoomOut();
        return;
      }

      wheelAccum += delta;
      if (Math.abs(wheelAccum) >= PINCH_ACCUM_THRESHOLD_PX) {
        const direction = wheelAccum < 0 ? -1 : 1;
        wheelAccum = 0;
        lastStepTime = now;
        if (direction < 0) zoomIn();
        else zoomOut();
      }
    }

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('wheel', onWheel);
    };
  }, [nativeAvailable, zoomIn, zoomOut, resetZoom]);

  return {
    zoom,
    zoomIn,
    zoomOut,
    resetZoom,
    setZoom: commitZoom,
    canZoomIn: zoom < MAX_ZOOM - 1e-6,
    canZoomOut: zoom > MIN_ZOOM + 1e-6,
    isDefaultZoom: Math.abs(zoom - DEFAULT_ZOOM) < 1e-6,
  };
}
