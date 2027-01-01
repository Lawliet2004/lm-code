/** Pages that were open in the browser panel, for the address field. Private pages are never here. */
export interface Visited { url: string; title: string; count: number; last: number }
const KEY = 'lmcode.browser-history.v1';
const MOST = 400;
let read: { raw: string | null; value: Visited[] } | undefined;

export function visited(): Visited[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* None. */ }
  if (read && read.raw === raw) return read.value;
  let list: unknown = [];
  try { list = JSON.parse(raw ?? '[]'); } catch { /* None. */ }
  const value = (Array.isArray(list) ? list : []).filter((entry): entry is Visited => entry && typeof entry.url === 'string' && typeof entry.title === 'string' && typeof entry.count === 'number' && typeof entry.last === 'number');
  read = { raw, value };
  return value;
}
const store = (list: Visited[]) => { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* It is a comfort only. */ } };
/** The address without anything that may sign somebody in. */
function plain(address: string): string | undefined {
  let url: URL;
  try { url = new URL(address); } catch { return undefined; }
  if (!/^https?:$/.test(url.protocol)) return undefined;
  url.hash = ''; url.username = ''; url.password = '';
  if (url.search.length > 120 || /token|code|key|secret|session|auth|sig|state|password/i.test(url.search)) url.search = '';
  return url.href;
}
export function remember(address: string, title = '') {
  const url = plain(address);
  if (!url) return;
  const list = visited(), known = list.find(entry => entry.url === url), now = Date.now();
  // Loading again a moment later is the same visit.
  const next = { url, title: title.slice(0, 160) || known?.title || '', count: (known?.count ?? 0) + (known && now - known.last < 30_000 ? 0 : 1), last: now };
  store([next, ...list.filter(entry => entry !== known)].slice(0, MOST));
}
export const forget = (url: string) => store(visited().filter(entry => entry.url !== url));
export const forgetAll = () => { try { localStorage.removeItem(KEY); } catch { /* None. */ } };

/** The best matches for what was typed, or the latest pages. */
export function suggestions(text: string, most = 6): Visited[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean), now = Date.now();
  const score = (entry: Visited) => {
    const address = entry.url.replace(/^https?:\/\/(www\.)?/, '').toLowerCase(), title = entry.title.toLowerCase();
    if (!words.every(word => address.includes(word.replace(/^https?:\/\/(www\.)?/, '')) || title.includes(word))) return 0;
    const begins = words.length > 0 && address.startsWith(words[0].replace(/^https?:\/\/(www\.)?/, ''));
    return (begins ? 40 : 0) + Math.min(20, entry.count) + 30 / (1 + (now - entry.last) / 86_400_000);
  };
  return visited().map(entry => ({ entry, value: score(entry) })).filter(item => item.value > 0).sort((a, b) => b.value - a.value).slice(0, most).map(item => item.entry);
}
