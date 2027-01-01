import { useEffect, useState } from 'react';
import type { ProviderAuthStatus } from './types';
import type { QuotaWindow } from './usage';

/** Accounts without usage left, and when it comes back. An account can say so
 * itself, or a turn failed because of it. */
const KEY = 'lmcode.usedUp.v1';
const CHANGED = 'lmcode-used-up-changed';

function load(): Record<string, number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return saved && typeof saved === 'object' ? Object.fromEntries(Object.entries(saved).filter(([, time]) => Number.isSafeInteger(time))) as Record<string, number> : {};
  } catch { return {}; }
}
/** Remembers what a failed turn found out. `null` once the account answers again. */
export function markUsedUp(account: string, until: number | null) {
  const all = Object.fromEntries(Object.entries(load()).filter(([id, time]) => id !== account && time > Date.now()));
  if (until) all[account] = until;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* It is asked again next time. */ }
  window.dispatchEvent(new Event(CHANGED));
}

/** When every exhausted window of an account has reset. Null while the account can still answer, or when it gives no time. */
export function quotaReset(auth: Pick<ProviderAuthStatus, 'usageWindows'>, now: number) {
  const limits = (auth.usageWindows ?? []).filter(w => w.usedPercent >= 100);
  if (!limits.length || limits.some(w => !w.resetsAt || !Number.isSafeInteger(w.resetsAt * 1000) || w.resetsAt * 1000 <= now)) return null;
  return Math.max(...limits.map(w => w.resetsAt! * 1000));
}
/** Antigravity reports its limits by model group. */
export function groupReset(windows: readonly QuotaWindow[], now: number) {
  const times = windows.filter(w => w.remainingFraction <= 0).map(w => Date.parse(w.resetTime ?? ''));
  if (!times.length || times.some(time => !Number.isFinite(time) || time <= now)) return null;
  return Math.max(...times);
}

export function usedUpUntil(account: string, auth: Pick<ProviderAuthStatus, 'usageWindows'> | undefined, now = Date.now()): number | null {
  const saved = load()[account] ?? 0;
  const until = Math.max(saved, (auth && quotaReset(auth, now)) || 0);
  return until > now ? until : null;
}

/** Follows the clock, so an account counts again the moment it has reset. */
export function useUsedUp(account: string, auth: Pick<ProviderAuthStatus, 'usageWindows'> | undefined): number | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const again = () => tick(value => value + 1);
    window.addEventListener(CHANGED, again);
    window.addEventListener('storage', again);
    return () => { window.removeEventListener(CHANGED, again); window.removeEventListener('storage', again); };
  }, []);
  const until = usedUpUntil(account, auth);
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => tick(value => value + 1), Math.min(until - Date.now() + 500, 2_000_000_000));
    return () => window.clearTimeout(timer);
  }, [until]);
  return until;
}
