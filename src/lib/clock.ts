import { appSettings } from './appSettings';

/* Every time in the app is written here, so one setting changes them all. */

const made = new Map<string, Intl.DateTimeFormat>();
function format(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const { clock } = appSettings();
  const key = clock + JSON.stringify(options);
  let found = made.get(key);
  if (!found) made.set(key, found = new Intl.DateTimeFormat(undefined, { ...options, ...(clock !== 'system' && options.hour && { hourCycle: clock === '24' ? 'h23' : 'h12' }) }));
  return found;
}
const safe = (time: number | Date, write: (date: Date) => string) => { const date = new Date(time); return Number.isNaN(date.getTime()) ? '' : write(date); };

/** 19:05 or 7:05 PM. */
export const formatTime = (time: number | Date, seconds = false): string =>
  safe(time, date => format({ hour: appSettings().clock === '24' ? '2-digit' : 'numeric', minute: '2-digit', ...(seconds && { second: '2-digit' }) }).format(date));
/** 31 Dec, and the year when it is another one. */
export const formatDay = (time: number | Date): string =>
  safe(time, date => format({ month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }).format(date));
export const formatDateTime = (time: number | Date): string => safe(time, date => `${formatDay(date)}, ${formatTime(date)}`);
/** A time soon to come: 14:00, tomorrow 14:00, Tuesday 14:00, or the date. */
export const formatSoon = (time: number, now = Date.now()): string => safe(time, date => {
  const midnight = (value: number | Date) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000);
  if (days === 0) return formatTime(date);
  if (days === 1) return `tomorrow ${formatTime(date)}`;
  return days > 1 && days < 7 ? `${format({ weekday: 'long' }).format(date)} ${formatTime(date)}` : formatDateTime(date);
});
