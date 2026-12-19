import { describe, expect, it } from 'vitest';
import {
  formatClockTime,
  formatTurnTimestamp,
  normalizeEpochMs,
  shouldShowTurnTimestamp,
} from './messageTime';

describe('messageTime', () => {
  it('normalizes epoch ms and seconds while ignoring synthetic test values', () => {
    expect(normalizeEpochMs(0)).toBeNull();
    expect(normalizeEpochMs(1)).toBeNull();
    expect(normalizeEpochMs(121000)).toBeNull();
    expect(normalizeEpochMs(1_797_616_782)).toBe(1_797_616_782_000);
    expect(normalizeEpochMs(1_797_616_782_395)).toBe(1_797_616_782_395);
    expect(normalizeEpochMs(Number.NaN)).toBeNull();
    expect(normalizeEpochMs(undefined)).toBeNull();
  });

  it('formats 24-hour clock times and relative turn labels', () => {
    const now = new Date(2026, 11, 18, 21, 0, 0);
    const today = new Date(2026, 11, 18, 16, 32, 0).getTime();
    const yesterday = new Date(2026, 11, 17, 9, 5, 0).getTime();
    const earlierYear = new Date(2025, 0, 4, 8, 7, 0).getTime();

    expect(formatClockTime(today)).toBe('16:32');
    expect(formatClockTime(yesterday)).toBe('09:05');
    expect(formatTurnTimestamp(today, now)).toBe('Today 16:32');
    expect(formatTurnTimestamp(yesterday, now)).toBe('Yesterday 09:05');
    expect(formatTurnTimestamp(earlierYear, now)).toContain('2025');
    expect(formatTurnTimestamp(earlierYear, now)).toContain('08:07');
    expect(formatTurnTimestamp(0, now)).toBe('');
  });

  it('shows turn separators on the first turn, after 5 minutes, or on a new day', () => {
    const t1 = new Date(2026, 11, 18, 16, 32, 0).getTime();
    const t2Soon = new Date(2026, 11, 18, 16, 35, 0).getTime();
    const t3Later = new Date(2026, 11, 18, 16, 37, 0).getTime();
    const nextDay = new Date(2026, 11, 19, 0, 1, 0).getTime();

    expect(shouldShowTurnTimestamp(0)).toBe(false);
    expect(shouldShowTurnTimestamp(t1)).toBe(true);
    expect(shouldShowTurnTimestamp(t2Soon, t1)).toBe(false);
    expect(shouldShowTurnTimestamp(t3Later, t1)).toBe(true);
    expect(shouldShowTurnTimestamp(nextDay, new Date(2026, 11, 18, 23, 59, 0).getTime())).toBe(true);
  });
});
