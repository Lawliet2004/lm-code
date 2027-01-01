import { beforeEach, expect, it } from 'vitest';
import { updateAppSettings } from './appSettings';
import { DEFAULT_SNOOZES, saveSnoozes, snoozeLabel, snoozes, snoozeUntil } from './snooze';

beforeEach(() => { localStorage.clear(); updateAppSettings({ clock: '24' }); });
const now = new Date(2026, 11, 31, 23, 59).getTime();
const at = (...parts: [number, number, number, number, number?]) => new Date(...parts).getTime();

it('finds the time a thread comes back', () => {
  expect(snoozeUntil({ kind: 'after', minutes: 90 }, now)).toBe(now + 90 * 60_000);
  expect(snoozeUntil({ kind: 'days', days: 1, time: '09:00' }, now)).toBe(at(2027, 0, 1, 9));
  // The next time the clock shows it, which can still be today.
  expect(snoozeUntil({ kind: 'time', time: '18:30' }, now)).toBe(at(2027, 0, 1, 18, 30));
  expect(snoozeUntil({ kind: 'time', time: '18:30' }, at(2026, 11, 31, 9))).toBe(at(2026, 11, 31, 18, 30));
  // 31 December 2026 is a Thursday.
  expect(snoozeUntil({ kind: 'weekday', weekday: 1, time: '08:00' }, now)).toBe(at(2027, 0, 4, 8));
  expect(snoozeUntil({ kind: 'weekday', weekday: 4, time: '08:00' }, now)).toBe(at(2027, 0, 7, 8));
});

it('says it in words and in the clock of the person', () => {
  expect(DEFAULT_SNOOZES.map(snoozeLabel)).toEqual(['In one hour', 'Tomorrow at 09:00', 'In a week at 09:00']);
  updateAppSettings({ clock: '12' });
  expect(snoozeLabel({ kind: 'weekday', weekday: 5, time: '16:30' })).toMatch(/^Friday at 4:30\sPM$/i);
  expect([{ kind: 'after', minutes: 45 }, { kind: 'after', minutes: 2880 }, { kind: 'days', days: 3, time: '08:00' }].map(one => snoozeLabel(one as never))[1]).toBe('In 2 days');
});

it('keeps only choices it understands', () => {
  localStorage.setItem('lmcode.snoozeChoices.v1', JSON.stringify([{ kind: 'after', minutes: 30 }, { kind: 'after', minutes: -1 }, { kind: 'days', days: 2, time: '25:00' }, null, 'x']));
  expect(snoozes()).toEqual([{ kind: 'after', minutes: 30 }]);
  saveSnoozes([]);
  expect(snoozes()).toEqual([]);
  saveSnoozes(null);
  expect(snoozes()).toBe(DEFAULT_SNOOZES);
});
