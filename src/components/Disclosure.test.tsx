import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Disclosure } from './Disclosure';

type Fake = { onfinish: (() => void) | null; cancel: () => void };
const running: Fake[] = [];

beforeEach(() => {
  running.length = 0;
  Element.prototype.animate = vi.fn(() => {
    const animation: Fake = { onfinish: null, cancel: vi.fn() };
    running.push(animation);
    return animation as unknown as Animation;
  });
});
afterEach(() => {
  delete (Element.prototype as Partial<Element>).animate;
  delete document.documentElement.dataset.motion;
});

function Row({ declined = false }: { declined?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <Disclosure data-testid="row" open={open} onOpenChange={next => { if (!declined) setOpen(next); }}>
      <summary>Row <button type="button">Copy</button></summary>
      <p>Body</p>
    </Disclosure>
    <button type="button" onClick={() => setOpen(value => !value)}>Toggle from the app</button>
  </>;
}
const row = () => screen.getByTestId('row');
const toggle = () => fireEvent.click(row().querySelector('summary')!);

it('keeps the content until the closing animation ends', () => {
  render(<Row />);
  toggle();
  expect(row()).toHaveAttribute('open');
  act(() => running[0].onfinish?.());
  toggle();
  expect(row()).toHaveAttribute('open');
  expect(row()).toHaveAttribute('data-closing');
  act(() => running[1].onfinish?.());
  expect(row()).not.toHaveAttribute('open');
  expect(row()).not.toHaveAttribute('data-closing');
  expect(row()).not.toHaveAttribute('data-moving');
});

it('reopens from a half-closed state without losing the row', () => {
  render(<Row />);
  toggle(); act(() => running[0].onfinish?.());
  toggle();
  toggle();
  expect(running[1].cancel).toHaveBeenCalled();
  expect(row()).toHaveAttribute('open');
  expect(row()).not.toHaveAttribute('data-closing');
});

it('settles at once with reduced motion or when the app changes the row', () => {
  render(<Row />);
  fireEvent.click(screen.getByText('Toggle from the app'));
  expect(row()).toHaveAttribute('open');
  fireEvent.click(screen.getByText('Toggle from the app'));
  expect(row()).not.toHaveAttribute('open');
  document.documentElement.dataset.motion = 'reduced';
  toggle();
  toggle();
  expect(row()).not.toHaveAttribute('open');
  expect(running).toHaveLength(0);
});

it('ignores clicks on controls in the summary and rows that decline to open', () => {
  const view = render(<Row />);
  fireEvent.click(screen.getByText('Copy'));
  expect(row()).not.toHaveAttribute('open');
  view.rerender(<Row declined />);
  toggle();
  expect(row()).not.toHaveAttribute('open');
  expect(running).toHaveLength(0);
});
