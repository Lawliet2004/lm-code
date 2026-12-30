import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Presence } from './Presence';

beforeEach(() => { vi.useFakeTimers(); Element.prototype.animate = vi.fn(); });
afterEach(() => { vi.useRealTimers(); delete (Element.prototype as Partial<Element>).animate; });
const frame = () => document.querySelector('.presence');

it('grows in when it comes later, and is simply there otherwise', () => {
  const first = render(<Presence show>Plan</Presence>);
  expect(frame()).not.toHaveAttribute('data-arriving');
  first.unmount();
  const later = render(<Presence show={false}>Plan</Presence>);
  expect(frame()).toBeNull();
  later.rerender(<Presence show>Plan</Presence>);
  expect(frame()).toHaveAttribute('data-arriving');
  act(() => { vi.advanceTimersByTime(300); });
  expect(frame()).not.toHaveAttribute('data-arriving');
});

it('keeps what it held until it has folded away', () => {
  const { rerender } = render(<Presence show>Two of four</Presence>);
  rerender(<Presence show={false}>{null}</Presence>);
  expect(screen.getByText('Two of four')).toBeInTheDocument();
  expect(frame()).toHaveAttribute('data-open', 'false');
  act(() => { vi.advanceTimersByTime(300); });
  expect(frame()).toBeNull();
  rerender(<Presence show>One of three</Presence>);
  expect(frame()).toHaveAttribute('data-arriving');
});

it('leaves at once without motion', () => {
  delete (Element.prototype as Partial<Element>).animate;
  const { rerender } = render(<Presence show>Plan</Presence>);
  rerender(<Presence show={false}>{null}</Presence>);
  expect(frame()).toBeNull();
});
