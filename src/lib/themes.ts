import { useSyncExternalStore } from 'react';
import { normalizeAppearance, type AppearancePreferences } from './appearance';
import { THEME_KEYS, type ThemeValues } from './themeFile';

/** A look the person made or imported. */
export interface SavedTheme { id: string; name: string; values: ThemeValues }
const KEY = 'lmcode-themes';
const MOST = 60;
const listeners = new Set<() => void>();
let read: { raw: string | null; value: SavedTheme[] } | undefined;

export const themeValues = (preferences: AppearancePreferences): ThemeValues => Object.fromEntries(THEME_KEYS.map(key => [key, preferences[key]])) as ThemeValues;
/** Only what the app understands, so a file cannot bring anything else in. */
export const cleanTheme = (values: Partial<ThemeValues>): ThemeValues => themeValues(normalizeAppearance({ ...values }));

export function savedThemes(): SavedTheme[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* None. */ }
  if (read && read.raw === raw) return read.value;
  let list: unknown = [];
  try { list = JSON.parse(raw ?? '[]'); } catch { /* None. */ }
  const value = (Array.isArray(list) ? list : []).flatMap((entry): SavedTheme[] => (entry && typeof entry.id === 'string' && typeof entry.name === 'string'
    ? [{ id: entry.id, name: entry.name.slice(0, 48), values: cleanTheme(entry.values ?? {}) }] : [])).slice(0, MOST);
  read = { raw, value };
  return value;
}
function store(list: SavedTheme[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { throw new Error('There is no room left for another theme. Delete one first.'); }
  for (const listener of listeners) listener();
}
/** A name that is not used yet: `Night`, then `Night 2`. */
function freeName(name: string, others: SavedTheme[]): string {
  const base = name.trim().slice(0, 44) || 'My theme';
  const taken = new Set(others.map(theme => theme.name.toLowerCase()));
  let next = base;
  for (let number = 2; taken.has(next.toLowerCase()); number++) next = `${base} ${number}`;
  return next;
}
export function addTheme(name: string, values: Partial<ThemeValues>): SavedTheme {
  const list = savedThemes();
  if (list.length >= MOST) throw new Error(`Keep at most ${MOST} themes.`);
  const theme = { id: `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: freeName(name, list), values: cleanTheme(values) };
  store([...list, theme]);
  return theme;
}
export function changeTheme(id: string, values: Partial<Omit<SavedTheme, 'id'>>) {
  const list = savedThemes();
  const name = values.name?.trim();
  if (values.name !== undefined && !name) throw new Error('Give the theme a name.');
  store(list.map(theme => (theme.id === id ? { ...theme, ...values, ...(name && { name: freeName(name, list.filter(other => other.id !== id)) }) } : theme)));
}
export const deleteTheme = (id: string) => store(savedThemes().filter(theme => theme.id !== id));
export const isTheme = (theme: SavedTheme, preferences: AppearancePreferences) => JSON.stringify(theme.values) === JSON.stringify(cleanTheme(themeValues(preferences)));
export const useSavedThemes = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  const other = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener('storage', other);
  return () => { listeners.delete(listener); window.removeEventListener('storage', other); };
}, savedThemes);
