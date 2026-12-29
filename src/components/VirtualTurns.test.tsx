import { act, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { indexAt, VirtualTurns, type TurnWindow } from './VirtualTurns';
import type { Message } from '../lib/types';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('finds variable sized rows at boundaries and clamps overscroll', () => {
  const edges = [0, 40, 900, 913];
  expect([-1, 10, 40, 899, 900, 2000].map(n => indexAt(edges, n))).toEqual([0, 0, 1, 1, 2, 2]);
});

it('bounds a 4000-turn transcript, preserves focused rows and compensates for height changes above the reader', () => {
  vi.useFakeTimers();
  let resize!: ResizeObserverCallback;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) { resize = cb; }
    observe() {}
    disconnect() {}
  });
  const viewport = createRef<HTMLDivElement>();
  const control = createRef<TurnWindow>();
  const ids = Array.from({length: 4000}, (_, i) => String(i));
  const turns: Message[][] = ids.map(id => [{ id, conversationId: 'a', content: id, reasoning: '', role: 'user', createdAt: 0, status: 'complete' }]);
  const { container } = render(<div ref={viewport}>
    <VirtualTurns ref={control} viewport={viewport} first={0} turns={turns} ids={ids}>
      {([message]) => <button>{message.id}</button>}
    </VirtualTurns>
  </div>);
  const scroll = viewport.current!;
  const list = container.querySelector<HTMLElement>('.virtual-turns')!;
  Object.defineProperty(scroll, 'clientHeight', { value: 640 });
  list.getBoundingClientRect = () => new DOMRect(0, -scroll.scrollTop, 800, 4000 * 280);
  const go = (index: number) => {
    scroll.scrollTop = index * 280;
    fireEvent.scroll(scroll);
    act(() => vi.advanceTimersByTime(20));
  };
  go(50);
  const row = (i: number) => list.querySelector<HTMLElement>(`[data-turn-index="${i}"]`);
  expect(row(50)).toHaveTextContent('50');
  expect(row(3999)).toBeVisible();
  expect(row(2000)).toBeNull();
  row(50)!.querySelector('button')!.focus();
  go(2000);
  expect(row(50)).toContainElement(document.activeElement as HTMLElement);
  expect(row(2000)).toBeVisible();
  act(() => resize([{ target: row(1998)!, contentRect: new DOMRect(0, 0, 800, 480), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }], {} as ResizeObserver));
  expect(scroll.scrollTop).toBe(2000 * 280 + 200);
  expect(list.querySelectorAll('button').length).toBeLessThan(20);
  act(() => control.current!.show(345));
  expect(row(345)).toBeVisible();
  expect(row(2000)).toBeNull();
});

it('does not reobserve mounted turns as text streams and locates a search result after the rows mount', () => {
  vi.useFakeTimers();
  const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    observe = observe;
    unobserve = unobserve;
    disconnect = disconnect;
  });
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  const turns: Message[][] = ids.map(id => [{ id, conversationId: 'a', content: id, reasoning: '', role: 'assistant', createdAt: 0, status: 'complete' }]);
  const viewport = createRef<HTMLDivElement>();
  const control = createRef<TurnWindow>();
  const shown = vi.fn(), scrollIntoView = vi.fn();
  const view = (content: string, hit?: string) => <div ref={viewport}>
    <VirtualTurns ref={control} viewport={viewport} first={0} turns={turns} ids={ids} hit={hit} onHitShown={shown}>
      {([message]) => <div ref={node => { if (node) node.scrollIntoView = scrollIntoView; }} data-message-id={message.id}>{message.id === '99' ? content : message.content}</div>}
    </VirtualTurns>
  </div>;
  const { container, rerender, unmount } = render(view('a'));
  expect(observe.mock.calls.length).toBeGreaterThan(1);
  observe.mockClear();
  rerender(view('ab'));
  rerender(view('abc'));
  expect(observe).not.toHaveBeenCalled();
  expect(unobserve).not.toHaveBeenCalled();
  expect(container.querySelector('[data-message-id="99"]')).toHaveTextContent('abc');
  rerender(view('abcd', '12'));
  expect(shown).toHaveBeenCalledWith('12');
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  expect(container.querySelector('[data-message-id="12"]')).toHaveClass('search-highlight');
  expect(unobserve).toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(2500));
  expect(container.querySelector('[data-message-id="12"]')).not.toHaveClass('search-highlight');
  unmount();
  expect(disconnect).toHaveBeenCalled();
});
