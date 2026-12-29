import { expect, it } from 'vitest';
import { isSettled, isSnoozed, morningAfter, settleMeta } from './settledThreads';

const day = 86_400_000;
const now = 100 * day;
const meta = { projectId: null, archived: false, pinned: false };
const manual = { autoSettleInactive: false, autoSettleInactiveDays: 7 };
const auto = { autoSettleInactive: true, autoSettleInactiveDays: 7 };

it('settles by hand and returns as soon as the thread is used again', () => {
  const settled = settleMeta({ ...meta, pinned: true }, true, now);
  expect(settled.pinned).toBe(false);
  expect(isSettled({ updatedAt: now - 5 }, settled, manual, now)).toBe(true);
  expect(isSettled({ updatedAt: now + 5 }, settled, manual, now + 10)).toBe(false);
});

it('settles quiet threads only after the chosen number of days', () => {
  expect(isSettled({ updatedAt: now - 6 * day }, meta, auto, now)).toBe(false);
  expect(isSettled({ updatedAt: now - 8 * day }, meta, auto, now)).toBe(true);
  expect(isSettled({ updatedAt: now - 8 * day }, undefined, manual, now)).toBe(false);
  expect(isSettled({ updatedAt: now - 8 * day }, { ...meta, pinned: true }, auto, now)).toBe(false);
});

it('keeps a thread the user brought back until it goes quiet again', () => {
  const kept = settleMeta(meta, false, now);
  expect(isSettled({ updatedAt: now - 30 * day }, kept, auto, now)).toBe(false);
  expect(isSettled({ updatedAt: now - 30 * day }, kept, auto, now + 8 * day)).toBe(true);
});

it('wakes on later activity or the deadline and avoids settling on return', () => {
  const sleeping = { ...meta, snoozedAt: now, snoozedUntil: now + 15 * day };
  const conversation = { updatedAt: now - 20 * day };
  expect(isSnoozed(conversation, sleeping, now)).toBe(true);
  expect(isSnoozed({ updatedAt: now + 1 }, sleeping, now + 2)).toBe(false);
  expect(isSnoozed(conversation, sleeping, sleeping.snoozedUntil)).toBe(false);
  expect(isSettled(conversation, sleeping, auto, sleeping.snoozedUntil)).toBe(false);
  expect(isSnoozed(conversation, settleMeta(sleeping, true, now), now)).toBe(false);
  expect(new Date(morningAfter(new Date(2026, 11, 31, 23, 59).getTime(), 1))).toEqual(new Date(2027, 0, 1, 9));
});
