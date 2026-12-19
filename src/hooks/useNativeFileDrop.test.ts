import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: Record<string, unknown> }) => void),
  unlisten: vi.fn(),
  nativeAvailable: true,
}));

vi.mock('../lib/api', () => ({
  get nativeAvailable() {
    return mocks.nativeAvailable;
  },
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (cb: (event: { payload: Record<string, unknown> }) => void) => {
      mocks.handler = cb;
      return mocks.unlisten;
    },
  }),
}));

import { resolveDropTarget, toLogicalPoint, useNativeFileDrop } from './useNativeFileDrop';

describe('useNativeFileDrop', () => {
  beforeEach(() => {
    mocks.handler = null;
    mocks.unlisten.mockClear();
    mocks.nativeAvailable = true;
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('converts physical coordinates on non-Linux and preserves GTK logical coords on Linux', () => {
    const origUa = navigator.userAgent;
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', configurable: true });
    expect(toLogicalPoint({ x: 400, y: 200 })).toEqual({ x: 200, y: 100 });

    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64)', configurable: true });
    expect(toLogicalPoint({ x: 400, y: 200 })).toEqual({ x: 400, y: 200 });
    expect(toLogicalPoint({ x: 1800, y: 1200 })).toEqual({ x: 900, y: 600 });

    Object.defineProperty(navigator, 'userAgent', { value: origUa, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
  });

  it('resolves drop zones via bounding rect fallback and toggles sidechat highlight', async () => {
    const sidebar = document.createElement('aside');
    sidebar.dataset.dropZone = 'sidebar';
    vi.spyOn(sidebar, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 260, bottom: 800, width: 260, height: 800, x: 0, y: 0, toJSON: () => ({}),
    });

    const sidechat = document.createElement('div');
    sidechat.dataset.dropZone = 'sidechat';
    vi.spyOn(sidechat, 'getBoundingClientRect').mockReturnValue({
      left: 900, top: 0, right: 1200, bottom: 800, width: 300, height: 800, x: 900, y: 0, toJSON: () => ({}),
    });

    document.body.append(sidebar, sidechat);

    const origUa = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64)', configurable: true });

    expect(resolveDropTarget({ x: 100, y: 200 }).zone).toBe('sidebar');
    expect(resolveDropTarget({ x: 1000, y: 200 }).zone).toBe('sidechat');
    expect(resolveDropTarget({ x: 500, y: 200 }).zone).toBe('chat');

    const onDropPaths = vi.fn();
    const { result, unmount } = renderHook(() => useNativeFileDrop(onDropPaths));
    await waitFor(() => expect(mocks.handler).not.toBeNull());

    act(() => {
      mocks.handler?.({ payload: { type: 'enter', paths: ['/tmp/a.pdf', '/tmp/b.png'], position: { x: 1000, y: 200 } } });
    });
    expect(result.current).toEqual({ activeZone: 'sidechat', itemCount: 2 });
    expect(sidechat.getAttribute('data-drop-active')).toBe('true');

    act(() => {
      mocks.handler?.({ payload: { type: 'over', position: { x: 100, y: 200 } } });
    });
    expect(result.current).toEqual({ activeZone: 'sidebar', itemCount: 2 });
    expect(sidechat.hasAttribute('data-drop-active')).toBe(false);

    act(() => {
      mocks.handler?.({ payload: { type: 'drop', paths: ['/tmp/my-folder'], position: { x: 100, y: 200 } } });
    });
    expect(result.current).toEqual({ activeZone: null, itemCount: 0 });
    expect(onDropPaths).toHaveBeenCalledWith(['/tmp/my-folder'], { zone: 'sidebar', element: sidebar });

    unmount();
    expect(mocks.unlisten).toHaveBeenCalled();

    Object.defineProperty(navigator, 'userAgent', { value: origUa, configurable: true });
  });

  it('prevents default browser navigation on window file dragover and drop', () => {
    const onDropPaths = vi.fn();
    const { unmount } = renderHook(() => useNativeFileDrop(onDropPaths));

    const dragOver = new Event('dragover', { cancelable: true }) as DragEvent;
    Object.defineProperty(dragOver, 'dataTransfer', {
      value: { types: ['Files'], files: [], items: [], dropEffect: '' },
    });
    window.dispatchEvent(dragOver);
    expect(dragOver.defaultPrevented).toBe(true);

    const drop = new Event('drop', { cancelable: true }) as DragEvent;
    Object.defineProperty(drop, 'dataTransfer', {
      value: { types: ['Files'], files: [], items: [] },
    });
    window.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);

    unmount();
  });
});
