import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFlow } from './useFlow';

let paints = 0;
function Text({ text, live, fresh }: { text: string; live: boolean; fresh?: boolean }) {
  paints++;
  return <p>{useFlow(text, live, fresh)}</p>;
}
const shown = () => document.querySelector('p')!.textContent!;
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const sentence = 'The list never receives the query, so the helper splits the text into segments and the list wraps the hits.';

describe('text on its way to the screen', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] }); Element.prototype.animate = vi.fn(); paints = 0; });
  afterEach(() => { vi.useRealTimers(); delete (Element.prototype as Partial<Element>).animate; });

  it('shows a piece word by word, and all of it soon', () => {
    render(<Text text={sentence} live fresh />);
    expect(shown()).toBe('');
    pass(70);
    expect(sentence.startsWith(shown())).toBe(true);
    expect(shown().length).toBeGreaterThan(10);
    expect(shown().length).toBeLessThan(sentence.length);
    expect(sentence[shown().length]).toBe(' ');
    pass(400);
    expect(shown()).toBe(sentence);
    expect(paints).toBeLessThan(16);
  });

  it('starts with everything when a thread is opened in the middle of an answer', () => {
    const { rerender } = render(<Text text={sentence} live />);
    expect(shown()).toBe(sentence);
    rerender(<Text text={`${sentence} One detail matters.`} live />);
    expect(shown()).toBe(sentence);
    pass(400);
    expect(shown()).toBe(`${sentence} One detail matters.`);
  });

  it('finishes quickly when the answer ends, and drops what was taken back', () => {
    const { rerender } = render(<Text text={sentence} live fresh />);
    pass(40);
    rerender(<Text text={sentence} live={false} fresh />);
    pass(300);
    expect(shown()).toBe(sentence);
    rerender(<Text text="The list" live fresh />);
    expect(shown()).toBe('The list');
  });

  it('goes on where it was when the sentence moves above a step', () => {
    const view = (moved: boolean) => moved ? <><Text key="note" text={sentence} live={false} /></> : <><Text key="answer" text={sentence} live fresh /></>;
    const { rerender } = render(view(false));
    pass(80);
    const before = shown();
    expect(before.length).toBeLessThan(sentence.length);
    rerender(view(true));
    expect(shown()).toBe(before.trim());
    pass(400);
    expect(shown()).toBe(sentence);
  });

  it('does not redraw text nobody watches', () => {
    const { rerender } = render(<Text text="The list" live={false} />);
    rerender(<Text text={sentence} live={false} />);
    expect(shown()).toBe(sentence);
    pass(500);
    expect(paints).toBe(2);
  });

  it('shows saved text and text without motion at once', () => {
    const { rerender } = render(<Text key="saved" text={sentence} live={false} />);
    expect(shown()).toBe(sentence);
    delete (Element.prototype as Partial<Element>).animate;
    rerender(<Text key="still" text={sentence} live fresh />);
    expect(shown()).toBe(sentence);
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });
});
