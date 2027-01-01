import { useSyncExternalStore } from 'react';
import { readGitPreferences } from './gitPreferences';

export interface DiffSettings {
  /** `auto` puts both versions side by side where there is room for it. */
  layout: 'auto' | 'unified' | 'split';
  /** `blue` keeps added and removed lines apart for people who cannot tell red from green. */
  colors: 'green' | 'blue';
  /** Lines that only differ in spaces count as unchanged. */
  hideSpaces: boolean;
  /** Which files start open in a list. `few` opens them while there are not many. */
  files: 'few' | 'open' | 'folded';
  wrap: boolean;
}
export const DEFAULT_DIFF_SETTINGS: DiffSettings = { layout: 'unified', colors: 'green', hideSpaces: false, files: 'few', wrap: true };
/** Up to this many files start open with `few`. */
export const FEW_FILES = 8;
const KEY = 'lmcode.diffSettings.v1';
const ALLOWED: Record<keyof DiffSettings, readonly unknown[]> = {
  layout: ['auto', 'unified', 'split'], colors: ['green', 'blue'], hideSpaces: [true, false], files: ['few', 'open', 'folded'], wrap: [true, false],
};

const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
function read(text: string | null): DiffSettings {
  // The layout used to be a setting of the Git page.
  let saved: Record<string, unknown> = text === null ? { layout: readGitPreferences().diffLayout } : {};
  if (text !== null) try { const value: unknown = JSON.parse(text); if (value && typeof value === 'object') saved = value as Record<string, unknown>; } catch { /* Start again. */ }
  return Object.fromEntries(Object.entries(DEFAULT_DIFF_SETTINGS).map(([key, usual]) => [key, ALLOWED[key as keyof DiffSettings].includes(saved[key]) ? saved[key] : usual])) as unknown as DiffSettings;
}
let raw = stored();
let current = read(raw);
const listeners = new Set<() => void>();
function refresh() {
  const next = stored();
  if (next === raw && next !== null) return;
  raw = next;
  const found = read(next);
  if (JSON.stringify(found) === JSON.stringify(current)) return;
  current = found;
  paint();
  for (const listener of listeners) listener();
}
/** Colors are tokens, so every place that shows a diff follows at once. */
function paint() {
  if (typeof document !== 'undefined') document.documentElement.dataset.diffColors = current.colors;
}
paint();
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY || event.key === null) refresh(); });

export function diffSettings(): DiffSettings { refresh(); return current; }
export function updateDiffSettings(patch: Partial<DiffSettings>) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...diffSettings(), ...patch })); } catch { /* It holds until the window closes. */ }
  refresh();
}
export function useDiffSettings(): DiffSettings {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, diffSettings);
}

/* Files someone has read. A file that changes again is new. */
const VIEWED = 'lmcode.viewedDiffs.v1';
const REMEMBERED = 400;
export function diffKey(path: string, diff: string): string {
  let hash = 5381;
  for (let index = 0; index < diff.length; index++) hash = ((hash * 33) ^ diff.charCodeAt(index)) >>> 0;
  return `${path}\0${diff.length}\0${hash.toString(36)}`;
}
function viewedList(): string[] {
  try { const list: unknown = JSON.parse(localStorage.getItem(VIEWED) ?? '[]'); return Array.isArray(list) ? list.filter(item => typeof item === 'string') : []; } catch { return []; }
}
export const wasViewed = (key: string) => viewedList().includes(key);
export function markViewed(key: string, viewed: boolean) {
  const rest = viewedList().filter(item => item !== key);
  try { localStorage.setItem(VIEWED, JSON.stringify(viewed ? [...rest, key].slice(-REMEMBERED) : rest)); } catch { /* Only a mark. */ }
}
