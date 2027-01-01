import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UsedUpNote } from '../components/UsedUpNote';
import { groupReset, markUsedUp, usedUpUntil, useUsedUp } from './usedUp';

const NOW = new Date(2026, 5, 10, 12, 0).getTime(), HOUR = 3_600_000;
beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ now: NOW }); });
afterEach(() => vi.useRealTimers());

it('believes what an account reports and what a failed turn found out, until the reset', () => {
  const full = (hours: number) => ({ usageWindows: [{ label: '5h', usedPercent: 100, resetsAt: (NOW + hours * HOUR) / 1000 }, { label: 'week', usedPercent: 40, resetsAt: (NOW + 90 * HOUR) / 1000 }] });
  expect(usedUpUntil('claude', full(2))).toBe(NOW + 2 * HOUR);
  expect(usedUpUntil('claude', full(-1))).toBeNull();
  expect(usedUpUntil('claude', undefined)).toBeNull();
  markUsedUp('claude', NOW + HOUR);
  markUsedUp('codex', NOW + 3 * HOUR);
  expect(usedUpUntil('claude', undefined)).toBe(NOW + HOUR);
  markUsedUp('claude', null);
  expect([usedUpUntil('claude', undefined), usedUpUntil('codex', undefined)]).toEqual([null, NOW + 3 * HOUR]);
  localStorage.setItem('lmcode.usedUp.v1', '{"claude":"soon"');
  expect(usedUpUntil('claude', undefined)).toBeNull();
});

it('reads the limits Antigravity reports by model group', () => {
  const group = (remainingFraction: number, hours: number | null) => ({ group: 'g', window: '5h', remainingFraction, resetTime: hours === null ? null : new Date(NOW + hours * HOUR).toISOString() });
  expect(groupReset([group(0, 2), group(.4, 5), group(0, 3)], NOW)).toBe(NOW + 3 * HOUR);
  expect(groupReset([group(.2, 2)], NOW)).toBeNull();
  expect(groupReset([group(0, null)], NOW)).toBeNull();
});

it('counts an account again the moment it has reset', () => {
  function State() { return <p>{useUsedUp('claude', undefined) ? 'resting' : 'ready'}</p>; }
  render(<State />);
  expect(screen.getByText('ready')).toBeVisible();
  act(() => markUsedUp('claude', NOW + HOUR));
  expect(screen.getByText('resting')).toBeVisible();
  act(() => { vi.advanceTimersByTime(HOUR + 1_000); });
  expect(screen.getByText('ready')).toBeVisible();
});

it('says when an account comes back and what starts instead', async () => {
  vi.useRealTimers();
  const run = vi.fn();
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
  render(<UsedUpNote rest={{ name: 'Claude', until: tomorrow.getTime(), instead: 'GPT', action: { label: 'Use Claude anyway', run } }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Claude has no usage left until tomorrow 09:00. This thread starts with GPT.');
  await userEvent.click(screen.getByRole('button', { name: 'Use Claude anyway' }));
  expect(run).toHaveBeenCalled();
});
