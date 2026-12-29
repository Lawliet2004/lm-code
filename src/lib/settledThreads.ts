import type { Conversation, TaskMeta } from './types';

const DAY_MS = 86_400_000;

export interface SettleRules {
  autoSettleInactive: boolean;
  autoSettleInactiveDays: number;
}

/**
 * A settled thread is finished work: out of the way, never deleted. Both marks
 * are times, so any later activity brings the thread back by itself.
 */
export function isSettled(
  conversation: Pick<Conversation, 'updatedAt'>,
  meta: Pick<TaskMeta, 'settledAt' | 'activeAt' | 'pinned' | 'snoozedAt' | 'snoozedUntil'> | undefined,
  rules: SettleRules,
  now: number,
): boolean {
  if (meta?.settledAt && conversation.updatedAt <= meta.settledAt) return true;
  if (!rules.autoSettleInactive || meta?.pinned) return false;
  // A long snooze should not immediately move into Settled at its deadline.
  const wake = meta?.snoozedAt && conversation.updatedAt <= meta.snoozedAt ? meta.snoozedUntil : null;
  const lastActive = Math.max(conversation.updatedAt, meta?.activeAt ?? 0, wake ?? 0);
  return now - lastActive > rules.autoSettleInactiveDays * DAY_MS;
}

export function settleMeta(meta: TaskMeta, settled: boolean, now: number): TaskMeta {
  if (meta.snoozedAt) meta = { ...meta, snoozedAt: null, snoozedUntil: null };
  return settled
    ? { ...meta, pinned: false, settledAt: now, activeAt: null }
    : { ...meta, settledAt: null, activeAt: now };
}

export function isSnoozed(
  item: Pick<Conversation, 'updatedAt'>,
  meta: TaskMeta | undefined,
  now: number,
): boolean {
  return !!meta?.snoozedAt && !meta.archived && item.updatedAt <= meta.snoozedAt &&
    (meta.snoozedUntil == null || meta.snoozedUntil > now);
}

/** Use calendar days so the morning presets stay at 09:00 across DST. */
export function morningAfter(now: number, days: number) {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return date.setHours(9, 0, 0, 0);
}
