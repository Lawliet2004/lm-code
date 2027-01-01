import { useSyncExternalStore } from 'react';
import { formatTime } from './clock';

/** One choice of the snooze menu. */
export type Snooze =
  | { kind: 'after'; minutes: number }
  /** The next time the clock shows it. */
  | { kind: 'time'; time: string }
  | { kind: 'days'; days: number; time: string }
  | { kind: 'weekday'; weekday: number; time: string };

export const DEFAULT_SNOOZES: readonly Snooze[] = [{ kind: 'after', minutes: 60 }, { kind: 'days', days: 1, time: '09:00' }, { kind: 'days', days: 7, time: '09:00' }];
export const MAX_SNOOZES = 8;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const KEY = 'lmcode.snoozeChoices.v1';

const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
function valid(value: unknown): value is Snooze {
  const one = value as Partial<Record<string, unknown>> | null;
  if (one?.kind === 'after') return whole(one.minutes, 1, 60 * 24 * 90);
  return typeof one?.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(one.time)
    && (one.kind === 'time' || one.kind === 'days' && whole(one.days, 1, 365) || one.kind === 'weekday' && whole(one.weekday, 0, 6));
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
function read(text: string | null): readonly Snooze[] {
  try { const saved: unknown = JSON.parse(text ?? 'null'); if (Array.isArray(saved)) return saved.filter(valid).slice(0, MAX_SNOOZES); } catch { /* Start again. */ }
  return DEFAULT_SNOOZES;
}
let raw = stored();
let current = read(raw);
const listeners = new Set<() => void>();
function refresh() {
  const next = stored();
  if (next === raw) return;
  raw = next; current = read(next);
  for (const listener of listeners) listener();
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY || event.key === null) refresh(); });
export function snoozes() { refresh(); return current; }
export function saveSnoozes(next: readonly Snooze[] | null) {
  try { if (next) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch { /* It holds until the window closes. */ }
  refresh();
}
export function useSnoozes() { return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, snoozes); }

/** When a thread comes back. Calendar days keep the clock time when it changes for summer. */
export function snoozeUntil(choice: Snooze, now: number): number {
  if (choice.kind === 'after') return now + choice.minutes * 60_000;
  const date = new Date(now), [hours, minutes] = choice.time.split(':').map(Number);
  date.setHours(hours, minutes, 0, 0);
  if (choice.kind === 'days') date.setDate(date.getDate() + choice.days);
  else {
    if (choice.kind === 'weekday') date.setDate(date.getDate() + (choice.weekday - date.getDay() + 7) % 7);
    if (date.getTime() <= now) date.setDate(date.getDate() + (choice.kind === 'weekday' ? 7 : 1));
  }
  return date.getTime();
}
const count = (value: number, one: string) => (value === 1 ? `one ${one}` : `${value} ${one}s`);
export function snoozeLabel(choice: Snooze): string {
  if (choice.kind === 'after') return `In ${choice.minutes % 1440 === 0 ? count(choice.minutes / 1440, 'day') : choice.minutes % 60 === 0 ? count(choice.minutes / 60, 'hour') : count(choice.minutes, 'minute')}`;
  const [hours, minutes] = choice.time.split(':').map(Number);
  const at = `at ${formatTime(new Date(2026, 0, 1, hours, minutes))}`;
  if (choice.kind === 'time') return `Next time it is ${at.slice(3)}`;
  if (choice.kind === 'weekday') return `${WEEKDAYS[choice.weekday]} ${at}`;
  return `${choice.days === 1 ? 'Tomorrow' : choice.days === 7 ? 'In a week' : `In ${choice.days} days`} ${at}`;
}
