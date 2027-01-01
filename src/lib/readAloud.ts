import { useSyncExternalStore } from 'react';
import { api } from './api';

let reading: string | undefined;
const listeners = new Set<() => void>();
const set = (id?: string) => { reading = id; for (const listener of listeners) listener(); };

/** What a voice should say of a reply: no code, no addresses, no marks. */
export function spoken(markdown: string): string {
  return markdown
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[^\n]*$|$(?![\s\S]))/gm, ' Code. ')
    .replace(/<[^>\n]{1,200}>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)]+/g, 'link')
    .replace(/^\s*\|?[\s:|-]{5,}\|?\s*$/gm, '').replace(/\|/g, ', ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+])\s+/gm, '').replace(/(\*\*|__|~~|`)/g, '').replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/([^\s.!?:;,])[ \t]*\n+/g, '$1.\n').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]*\n\s*/g, '\n').trim();
}
/** Starts reading, or stops when this is being read already. */
export async function toggleReading(id: string, markdown: string) {
  if (reading === id) { set(); await api.readAloud(); return; }
  set(id);
  try { await api.readAloud(spoken(markdown)); } finally { if (reading === id) set(); }
}
export const useReading = (id: string) => useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => reading === id);
