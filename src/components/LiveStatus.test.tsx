import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveStatus } from './LiveStatus';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const status = () => screen.queryByRole('status')?.querySelector('.activity-text')?.textContent;

it('tells starting an agent from its thinking, and says who takes the time', () => {
  const { rerender } = render(<LiveStatus label="Starting Antigravity…" from="Antigravity" />);
  expect(status()).toBe('Starting Antigravity');
  pass(8_000);
  expect(status()).toBe('Starting Antigravity');
  rerender(<LiveStatus from="Antigravity" />);
  expect(status()).toBe('Thinking');
  pass(6_100);
  expect(status()).toBe('ThinkingWaiting for Antigravity');
});

it('starts counting the silence again after every step', () => {
  const { rerender } = render(<LiveStatus from="Antigravity" started />);
  pass(6_100);
  expect(status()).toBe('WorkingWaiting for Antigravity');
  rerender(<LiveStatus from="Antigravity" started covered="steps" />);
  expect(status()).toBeUndefined();
  rerender(<LiveStatus from="Antigravity" started />);
  expect(status()).toBe('Working');
});

it('blames nobody while it waits for you', () => {
  render(<LiveStatus from="Antigravity" label="Waiting for your approval" waiting />);
  pass(20_000);
  expect(status()).toBe('Waiting for your approval');
});
