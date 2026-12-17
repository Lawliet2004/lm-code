import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setZoomMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ setZoom: setZoomMock }),
}));

import { useZoom } from './useZoom';
import {
  CHROME_ZOOM_LEVELS,
  clampZoom,
  formatZoomPercent,
  loadZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomIn,
  nextZoomOut,
  saveZoom,
  ZOOM_STORAGE_KEY,
  zoomActionFromKeyEvent,
} from '../lib/zoom';

describe('zoom helpers', () => {
  beforeEach(() => {
    localStorage.removeItem(ZOOM_STORAGE_KEY);
    document.documentElement.style.zoom = '';
  });

  it('steps through Chrome zoom presets and clamps bounds', () => {
    expect(nextZoomIn(1)).toBe(1.1);
    expect(nextZoomIn(1.1)).toBe(1.25);
    expect(nextZoomIn(MAX_ZOOM)).toBe(MAX_ZOOM);
    expect(nextZoomOut(1)).toBe(0.9);
    expect(nextZoomOut(0.9)).toBe(0.8);
    expect(nextZoomOut(MIN_ZOOM)).toBe(MIN_ZOOM);
    expect(clampZoom('bad')).toBe(1);
    expect(clampZoom(0.05)).toBe(MIN_ZOOM);
    expect(clampZoom(12)).toBe(MAX_ZOOM);
    expect(formatZoomPercent(1.25)).toBe('125%');
    expect(CHROME_ZOOM_LEVELS).toContain(1);
  });

  it('recognizes Chrome-compatible zoom keyboard shortcuts', () => {
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '=', code: 'Equal' })).toBe('in');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: '+', code: 'Equal' })).toBe('in');
    expect(zoomActionFromKeyEvent({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, key: '+', code: 'NumpadAdd' })).toBe('in');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '-', code: 'Minus' })).toBe('out');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: '_', code: 'Minus' })).toBe('out');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '-', code: 'NumpadSubtract' })).toBe('out');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '0', code: 'Digit0' })).toBe('reset');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '0', code: 'Numpad0' })).toBe('reset');
    expect(zoomActionFromKeyEvent({ ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, key: '=', code: 'Equal' })).toBeNull();
    expect(zoomActionFromKeyEvent({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: '+', code: 'Equal' })).toBeNull();
  });

  it('persists non-default zoom and clears default zoom in localStorage', () => {
    expect(loadZoom()).toBe(1);
    saveZoom(1.25);
    expect(loadZoom()).toBe(1.25);
    saveZoom(1);
    expect(localStorage.getItem(ZOOM_STORAGE_KEY)).toBeNull();
  });
});

describe('useZoom', () => {
  beforeEach(() => {
    setZoomMock.mockClear();
    localStorage.removeItem(ZOOM_STORAGE_KEY);
    document.documentElement.style.zoom = '';
  });

  afterEach(() => {
    document.documentElement.style.zoom = '';
  });

  it('handles Ctrl+/Ctrl-/Ctrl+0 shortcuts in native Tauri mode and calls setZoom', async () => {
    const { result } = renderHook(() => useZoom({ nativeAvailable: true }));
    expect(result.current.zoom).toBe(1);
    expect(setZoomMock).not.toHaveBeenCalled();

    act(() => {
      fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    });
    expect(result.current.zoom).toBe(1.1);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1.1));

    act(() => {
      fireEvent.keyDown(window, { key: '+', ctrlKey: true, shiftKey: true });
    });
    expect(result.current.zoom).toBe(1.25);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1.25));

    act(() => {
      fireEvent.keyDown(window, { key: '-', ctrlKey: true });
    });
    expect(result.current.zoom).toBe(1.1);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1.1));

    act(() => {
      fireEvent.keyDown(window, { key: '0', ctrlKey: true });
    });
    expect(result.current.zoom).toBe(1);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1));
  });

  it('handles Ctrl+mouse scroll wheel up and down and respects defaultPrevented', async () => {
    const { result } = renderHook(() => useZoom({ nativeAvailable: true }));

    // Plain wheel scroll without Ctrl does nothing.
    act(() => {
      const event = new WheelEvent('wheel', { deltaY: -120, cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    expect(result.current.zoom).toBe(1);

    // Ctrl+wheel up zooms in and prevents scrolling.
    act(() => {
      const event = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(result.current.zoom).toBe(1.1);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1.1));

    // Ctrl+wheel down zooms out and prevents scrolling.
    act(() => {
      const event = new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(result.current.zoom).toBe(1);
    await waitFor(() => expect(setZoomMock).toHaveBeenLastCalledWith(1));

    // Inner canvas/diagram that already called preventDefault() owns Ctrl+wheel.
    act(() => {
      const event = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true });
      event.preventDefault();
      window.dispatchEvent(event);
    });
    expect(result.current.zoom).toBe(1);
  });

  it('accumulates small trackpad pinch deltas instead of jumping every tiny event', () => {
    const { result } = renderHook(() => useZoom({ nativeAvailable: true }));

    act(() => {
      // First event starts gesture -> 1 step (1 -> 1.1)
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -4, ctrlKey: true, cancelable: true }));
    });
    expect(result.current.zoom).toBe(1.1);

    act(() => {
      // Subsequent small deltas under threshold (< 40px) do not jump repeatedly.
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -5, ctrlKey: true, cancelable: true }));
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -5, ctrlKey: true, cancelable: true }));
    });
    expect(result.current.zoom).toBe(1.1);

    act(() => {
      // Crossing >= 40px advances one step (1.1 -> 1.25).
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -32, ctrlKey: true, cancelable: true }));
    });
    expect(result.current.zoom).toBe(1.25);
  });

  it('restores saved zoom on mount in native Tauri mode', async () => {
    localStorage.setItem(ZOOM_STORAGE_KEY, '1.25');
    const { result } = renderHook(() => useZoom({ nativeAvailable: true }));
    expect(result.current.zoom).toBe(1.25);
    await waitFor(() => expect(setZoomMock).toHaveBeenCalledWith(1.25));
  });

  it('leaves native browser zoom shortcuts unintercepted when not in Tauri and supports menu CSS fallback', async () => {
    const { result } = renderHook(() => useZoom({ nativeAvailable: false }));

    act(() => {
      const keyEvent = new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true });
      window.dispatchEvent(keyEvent);
      expect(keyEvent.defaultPrevented).toBe(false);
    });
    expect(result.current.zoom).toBe(1);

    // Programmatic/menu zoom still works in browser preview via CSS zoom fallback.
    act(() => {
      result.current.zoomIn();
    });
    expect(result.current.zoom).toBe(1.1);
    await waitFor(() => expect(document.documentElement.style.zoom).toBe('1.1'));
  });
});
