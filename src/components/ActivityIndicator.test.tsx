import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThinkingIndicator } from './ActivityIndicator';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('pauses the ribbon while hidden and releases the observer on unmount', () => {
  const disconnect = vi.fn();
  let report!: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report) { report = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const view = render(<ThinkingIndicator />);
  const marker = view.container.querySelector<HTMLElement>('.thinking-indicator')!;
  expect(marker.style.animationPlayState).toBe('running');
  report([{ isIntersecting: false }]);
  expect(marker.style.animationPlayState).toBe('paused');
  hidden.mockReturnValue(true);
  report([{ isIntersecting: true }]);
  expect(marker.style.animationPlayState).toBe('paused');
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(marker.style.animationPlayState).toBe('running');
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(marker.style.animationPlayState).toBe('');
});
