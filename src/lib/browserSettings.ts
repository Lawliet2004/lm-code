import { useSyncExternalStore } from 'react';

/** Links in answers, the panel's address field and how a new page starts. */
export interface BrowserSettings {
  links: 'app' | 'system';
  search: SearchEngine;
  /** `%s` is what was typed. */
  searchUrl: string;
  zoom: number;
  device: string;
  scheme: PageScheme;
  /** `''` is the shared profile. */
  profile: string;
  /** Pages that were open come up in the address field. */
  suggest: boolean;
  /** Pictures in a second of a recording. */
  recordRate: 10 | 15 | 30;
  /** Shows the pointer, clicks and shortcut keys in a recording. */
  recordMarks: boolean;
}
export type PageScheme = 'system' | 'light' | 'dark';
export type SearchEngine = 'duckduckgo' | 'google' | 'bing' | 'brave' | 'startpage' | 'ecosia' | 'kagi' | 'custom';

export const SEARCH_ENGINES: readonly { value: SearchEngine; label: string; url: string }[] = [
  { value: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  { value: 'google', label: 'Google', url: 'https://www.google.com/search?q=%s' },
  { value: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  { value: 'brave', label: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  { value: 'startpage', label: 'Startpage', url: 'https://www.startpage.com/sp/search?query=%s' },
  { value: 'ecosia', label: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
  { value: 'kagi', label: 'Kagi', url: 'https://kagi.com/search?q=%s' },
];
/** Sizes in the pixels a page sees. `0` follows the panel. */
export const DEVICES: readonly { id: string; label: string; width: number; height: number }[] = [
  { id: 'fit', label: 'Fit the panel', width: 0, height: 0 },
  { id: 'small', label: 'Small phone', width: 360, height: 640 },
  { id: 'iphone', label: 'iPhone 16', width: 393, height: 852 },
  { id: 'pixel', label: 'Pixel 9', width: 412, height: 923 },
  { id: 'ipad', label: 'iPad Air', width: 820, height: 1180 },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800 },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'hd', label: 'Full HD', width: 1920, height: 1080 },
];
export const SHARED = '';
export const PRIVATE = 'private';

const KEY = 'lmcode.browser.v1';
const DEFAULTS: BrowserSettings = { links: 'app', search: 'duckduckgo', searchUrl: '', zoom: 1, device: 'fit', scheme: 'system', profile: SHARED, suggest: true, recordRate: 15, recordMarks: true };
const listeners = new Set<() => void>();
let read: { raw: string | null; value: BrowserSettings } | undefined;

export function browserSettings(): BrowserSettings {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* Defaults. */ }
  if (read && read.raw === raw) return read.value;
  let saved: Partial<BrowserSettings> = {};
  try { const parsed: unknown = JSON.parse(raw ?? '{}'); if (parsed && typeof parsed === 'object') saved = parsed; } catch { /* Defaults. */ }
  const value: BrowserSettings = {
    links: saved.links === 'system' ? 'system' : 'app',
    search: SEARCH_ENGINES.some(engine => engine.value === saved.search) || saved.search === 'custom' ? saved.search! : DEFAULTS.search,
    searchUrl: typeof saved.searchUrl === 'string' ? saved.searchUrl : '',
    zoom: typeof saved.zoom === 'number' && saved.zoom >= 0.25 && saved.zoom <= 3 ? saved.zoom : 1,
    device: DEVICES.some(device => device.id === saved.device) ? saved.device! : 'fit',
    scheme: saved.scheme === 'light' || saved.scheme === 'dark' ? saved.scheme : 'system',
    profile: typeof saved.profile === 'string' ? saved.profile : SHARED,
    suggest: saved.suggest !== false,
    recordRate: saved.recordRate === 10 || saved.recordRate === 30 ? saved.recordRate : 15,
    recordMarks: saved.recordMarks !== false,
  };
  read = { raw, value };
  return value;
}
export function updateBrowserSettings(values: Partial<BrowserSettings>) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...browserSettings(), ...values })); } catch { return; }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  // Another window can change them too.
  const other = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener('storage', other);
  return () => { listeners.delete(listener); window.removeEventListener('storage', other); };
};
export const useBrowserSettings = () => useSyncExternalStore(subscribe, browserSettings, browserSettings);

/** Only a web address with a place for the search words. */
export const isSearchUrl = (url: string) => { try { return url.includes('%s') && ['http:', 'https:'].includes(new URL(url.replace('%s', 'x')).protocol); } catch { return false; } };
export function searchAddress(words: string, settings = browserSettings()): string {
  const own = settings.search === 'custom' && isSearchUrl(settings.searchUrl) ? settings.searchUrl : undefined;
  return (own ?? SEARCH_ENGINES.find(engine => engine.value === settings.search)?.url ?? SEARCH_ENGINES[0].url).replace('%s', encodeURIComponent(words));
}

/* What a tab shows, kept while another tab is in front or the page floats. */
export interface BrowserView { zoom: number; width: number; height: number; device: string; scheme: PageScheme; profile: string }
const views = new Map<string, BrowserView>();
export function browserView(tab: string): BrowserView {
  let view = views.get(tab);
  if (!view) {
    const { zoom, device, scheme, profile } = browserSettings();
    const size = DEVICES.find(item => item.id === device) ?? DEVICES[0];
    views.set(tab, view = { zoom, device, width: size.width, height: size.height, scheme, profile });
  }
  return view;
}
export const keepBrowserView = (tab: string, view: BrowserView) => { views.set(tab, view); };
export const forgetBrowserView = (tab: string) => { views.delete(tab); };

/** How much smaller a device is drawn so it fits. Never larger than it is. */
export function fitDevice(device: { width: number; height: number }, room: { width: number; height: number }): number {
  if (!device.width || !device.height || !room.width || !room.height) return 1;
  return Math.max(0.1, Math.min(1, room.width / device.width, room.height / device.height));
}
