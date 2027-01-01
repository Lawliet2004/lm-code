import { useSyncExternalStore } from 'react';

/** Another computer whose LM Code this one can open. Its sign-in is a cookie of the built-in browser. */
export interface Computer { id: string; name: string; url: string; opened: number | null }
const KEY = 'lmcode.computers.v1';
const listeners = new Set<() => void>();
let read: { raw: string | null; value: Computer[] } | undefined;

export function computers(): Computer[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* None. */ }
  if (read && read.raw === raw) return read.value;
  let list: unknown = [];
  try { list = JSON.parse(raw ?? '[]'); } catch { /* None. */ }
  const value = (Array.isArray(list) ? list : []).filter((entry): entry is Computer => entry && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.url === 'string');
  read = { raw, value };
  return value;
}
function store(list: Computer[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  for (const listener of listeners) listener();
}
/** A pairing link, and the address that stays once it was used. */
export function readLink(text: string): { link: string; url: string } {
  let link: URL;
  try { link = new URL(text.trim()); } catch { throw new Error('Paste the whole link that the other computer shows.'); }
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password) throw new Error('Paste the whole link that the other computer shows.');
  return { link: link.href, url: `${link.origin}/` };
}
export function addComputer(text: string, name = ''): { computer: Computer; link: string } {
  const { link, url } = readLink(text);
  const list = computers();
  const known = list.find(entry => entry.url === url);
  const computer: Computer = { id: known?.id ?? `computer-${Date.now().toString(36)}`, name: name.trim() || known?.name || new URL(url).hostname, url, opened: Date.now() };
  store([...list.filter(entry => entry.id !== computer.id), computer]);
  return { computer, link };
}
export const changeComputer = (id: string, values: Partial<Omit<Computer, 'id'>>) => store(computers().map(entry => (entry.id === id ? { ...entry, ...values } : entry)));
export const removeComputer = (id: string) => store(computers().filter(entry => entry.id !== id));
export const useComputers = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  const other = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener('storage', other);
  return () => { listeners.delete(listener); window.removeEventListener('storage', other); };
}, computers);
