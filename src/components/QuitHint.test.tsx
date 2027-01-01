import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOLD_MS, QuitHint } from './QuitHint';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const quit = vi.fn(), close = vi.fn();
beforeEach(() => { quit.mockClear(); close.mockClear(); });
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it('quits once the keys were held long enough', () => {
  render(<QuitHint mode="hold" presses={1} onQuit={quit} onClose={close} />);
  expect(screen.getByRole('status')).toHaveTextContent('Hold');
  pass(HOLD_MS - 1); expect(quit).not.toHaveBeenCalled();
  pass(1); expect(quit).toHaveBeenCalledOnce();
});

it('stays open when the keys are let go, and can be tried again', () => {
  const { rerender } = render(<QuitHint mode="hold" presses={1} onQuit={quit} onClose={close} />);
  pass(300); fireEvent.keyUp(window, { key: 'q' }); pass(1000);
  expect(quit).not.toHaveBeenCalled();
  rerender(<QuitHint mode="hold" presses={2} onQuit={quit} onClose={close} />);
  pass(600); expect(close).not.toHaveBeenCalled();
  pass(300); expect(quit).toHaveBeenCalledOnce();
});

it('needs the second press in time', () => {
  const { rerender } = render(<QuitHint mode="twice" presses={1} onQuit={quit} onClose={close} />);
  pass(2500); expect(close).toHaveBeenCalledOnce(); expect(quit).not.toHaveBeenCalled();
  rerender(<QuitHint mode="twice" presses={2} onQuit={quit} onClose={close} />);
  expect(quit).toHaveBeenCalledOnce();
});
