import { useSyncExternalStore } from 'react';

/** A line of a pull request, as the diff shows it. */
export interface LinePlace {
  path: string;
  /** The name before the change, when it was another one. */
  oldPath?: string;
  side: 'before' | 'after';
  line: number;
  /** The first line, when the comment is about several. */
  startLine?: number;
  /** The same line on the other side, when it did not change. */
  otherLine?: number;
  /** What the line says. A comment whose line reads differently now has lost its place. */
  text: string;
}
/** A comment nobody else has seen yet. */
export interface ReviewDraft extends LinePlace { id: string; body: string }

const PREFIX = 'lmcode.pr.drafts.';
const NONE: readonly ReviewDraft[] = [];
const cache = new Map<string, { raw: string | null; list: readonly ReviewDraft[] }>();
const listeners = new Set<() => void>();
const say = () => { for (const listener of listeners) listener(); };
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key?.startsWith(PREFIX) || event.key === null) say(); });

export const placeKey = (place: Pick<LinePlace, 'path' | 'side' | 'line'>) => `${place.path}\0${place.side}\0${place.line}`;

/** Drafts belong to the pull request, not to one of its commits. */
export function reviewDrafts(url: string): readonly ReviewDraft[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(PREFIX + url); } catch { /* This session only. */ }
  const known = cache.get(url);
  if (known && known.raw === raw) return known.list;
  let list = NONE;
  try {
    const saved: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(saved)) list = saved.filter((one): one is ReviewDraft => !!one && typeof one.id === 'string' && typeof one.path === 'string' && typeof one.body === 'string' && Number.isSafeInteger(one.line) && (one.side === 'before' || one.side === 'after'));
  } catch { /* A damaged entry starts again. */ }
  cache.set(url, { raw, list });
  return list;
}
export function saveReviewDrafts(url: string, list: readonly ReviewDraft[]) {
  const raw = list.length ? JSON.stringify(list) : null;
  try { if (raw) localStorage.setItem(PREFIX + url, raw); else localStorage.removeItem(PREFIX + url); } catch { /* This session only. */ }
  cache.set(url, { raw, list });
  say();
}
export function putReviewDraft(url: string, draft: Omit<ReviewDraft, 'id'> & { id?: string }) {
  const saved = { ...draft, id: draft.id ?? crypto.randomUUID() };
  const list = reviewDrafts(url);
  saveReviewDrafts(url, list.some(item => item.id === saved.id) ? list.map(item => (item.id === saved.id ? saved : item)) : [...list, saved]);
}
export const dropReviewDraft = (url: string, id: string) => saveReviewDrafts(url, reviewDrafts(url).filter(item => item.id !== id));
export function useReviewDrafts(url: string) {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => reviewDrafts(url));
}
