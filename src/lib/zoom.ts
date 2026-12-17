import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';

export const ZOOM_STORAGE_KEY = 'locallm-zoom';
export const ZOOM_CHANGE_EVENT = 'locallm-zoom-change';
export const DEFAULT_ZOOM = 1;

/** Preset zoom levels matching Chromium's standard page zoom steps. */
export const CHROME_ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
] as const;

export const MIN_ZOOM = CHROME_ZOOM_LEVELS[0];
export const MAX_ZOOM = CHROME_ZOOM_LEVELS[CHROME_ZOOM_LEVELS.length - 1];
const ZOOM_EPSILON = 1e-6;

export type ZoomAction = 'in' | 'out' | 'reset';

export function clampZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_ZOOM;
  if (value <= MIN_ZOOM) return MIN_ZOOM;
  if (value >= MAX_ZOOM) return MAX_ZOOM;
  return Number(value.toFixed(4));
}

export function nextZoomIn(current: number): number {
  const safe = clampZoom(current);
  for (const level of CHROME_ZOOM_LEVELS) {
    if (level > safe + ZOOM_EPSILON) return level;
  }
  return MAX_ZOOM;
}

export function nextZoomOut(current: number): number {
  const safe = clampZoom(current);
  for (let i = CHROME_ZOOM_LEVELS.length - 1; i >= 0; i -= 1) {
    if (CHROME_ZOOM_LEVELS[i] < safe - ZOOM_EPSILON) return CHROME_ZOOM_LEVELS[i];
  }
  return MIN_ZOOM;
}

export function formatZoomPercent(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`;
}

export function loadZoom(): number {
  try {
    const raw = localStorage.getItem(ZOOM_STORAGE_KEY);
    if (!raw) return DEFAULT_ZOOM;
    return clampZoom(Number(raw));
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function saveZoom(zoom: number): void {
  try {
    const clamped = clampZoom(zoom);
    if (clamped === DEFAULT_ZOOM) localStorage.removeItem(ZOOM_STORAGE_KEY);
    else localStorage.setItem(ZOOM_STORAGE_KEY, String(clamped));
  } catch {
    /* Local storage unavailable; keep zoom for this session. */
  }
}

/** Map Chrome-compatible zoom keyboard shortcuts (Ctrl/Cmd with +, =, -, _, 0). */
export function zoomActionFromKeyEvent(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>): ZoomAction | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') return 'in';
  if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') return 'out';
  if (event.key === '0' || event.code === 'Numpad0' || (event.code === 'Digit0' && !event.shiftKey)) return 'reset';
  return null;
}

/** Normalize wheel deltaY to CSS pixel units across pixel, line, and page modes. */
export function normalizeWheelDeltaY(event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  if (event.deltaMode === 1) return event.deltaY * 32;
  if (event.deltaMode === 2) return event.deltaY * 400;
  return event.deltaY;
}

/**
 * Apply the zoom factor to the native Tauri webview when running in Tauri, or
 * fall back to root CSS zoom for menu/command interactions in browser preview.
 */
export async function applyWebviewZoom(zoom: number, useNative = isTauri()): Promise<void> {
  const clamped = clampZoom(zoom);
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (useNative) {
    if (root && root.style.zoom) root.style.zoom = '';
    try {
      await getCurrentWebview().setZoom(clamped);
    } catch {
      /* Webview zoom unavailable in test or detached contexts. */
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(ZOOM_CHANGE_EVENT, { detail: clamped }));
    }
    return;
  }
  if (!useNative && root) {
    root.style.zoom = clamped === DEFAULT_ZOOM ? '' : String(clamped);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(ZOOM_CHANGE_EVENT, { detail: clamped }));
    }
  }
}
