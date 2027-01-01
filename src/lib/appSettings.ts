import { useSyncExternalStore } from 'react';

/** `away` means that the person is not looking at the thread. */
export type When = 'never' | 'away' | 'always';
export type Clock = 'system' | '12' | '24';

export interface AppSettings {
  /** When the operating system tells about a thread. */
  notifyDone: When;
  notifyNeeded: When;
  notifyFailed: When;
  notifySound: boolean;
  /** Notifications can be read on a locked screen, so the answer stays out by default. */
  notifyText: boolean;
  clock: Clock;
  /** How the quit shortcut works. */
  quitKey: 'hold' | 'twice' | 'once';
  askQuit: boolean;
  askTerminal: boolean;
  askTrash: boolean;
  askArchive: boolean;
  askUnpin: boolean;
  /** Where a thread opens: at its end, or at what was asked last. */
  openAt: 'end' | 'question';
  /** Where a file named in an answer opens. */
  filesIn: 'panel' | 'editor';
  /** Makes pictures wider or higher than models can use smaller before they are attached. */
  shrinkPictures: boolean;
  /** The buttons under the thread list. Settings always stays. */
  dockPulls: boolean;
  dockIssues: boolean;
  dockUsage: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  notifyDone: 'away', notifyNeeded: 'away', notifyFailed: 'away', notifySound: true, notifyText: false,
  clock: '24', quitKey: 'hold', askQuit: true, askTerminal: true, askTrash: false, askArchive: false, askUnpin: false, openAt: 'end', filesIn: 'panel', shrinkPictures: true, dockPulls: true, dockIssues: true, dockUsage: true,
};
const KEY = 'lmcode.appSettings.v1';
const ALLOWED: Partial<Record<keyof AppSettings, readonly unknown[]>> = {
  notifyDone: ['never', 'away', 'always'], notifyNeeded: ['never', 'away', 'always'], notifyFailed: ['never', 'away', 'always'], clock: ['system', '12', '24'], quitKey: ['hold', 'twice', 'once'], openAt: ['end', 'question'], filesIn: ['panel', 'editor'],
};

function read(text: string | null): AppSettings {
  let saved: Record<string, unknown> = {};
  try { const value: unknown = JSON.parse(text ?? '{}'); if (value && typeof value === 'object') saved = value as Record<string, unknown>; } catch { /* Damaged settings start again. */ }
  return Object.fromEntries(Object.entries(DEFAULT_APP_SETTINGS).map(([key, usual]) => {
    const allowed = ALLOWED[key as keyof AppSettings] ?? [true, false];
    return [key, allowed.includes(saved[key]) ? saved[key] : usual];
  })) as unknown as AppSettings;
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
let raw = stored();
let current = read(raw);
const listeners = new Set<() => void>();
/** Another window may have changed them. */
function refresh() {
  const next = stored();
  if (next === raw) return;
  raw = next;
  current = read(next);
  for (const listener of listeners) listener();
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY || event.key === null) refresh(); });

export function appSettings(): AppSettings { refresh(); return current; }
export function updateAppSettings(patch: Partial<AppSettings>) {
  localStorage.setItem(KEY, JSON.stringify({ ...appSettings(), ...patch }));
  refresh();
}
export function useAppSettings(): AppSettings {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, appSettings);
}
