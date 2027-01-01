import { useSyncExternalStore } from 'react';
import { api } from './api';
import { formatDateTime } from './clock';
import type { ThreadPlace, ThreadStep, WorkspaceIndex } from './types';

/**
 * Moving threads out of the way, and back. Every move leaves a notice that can
 * undo it for a while, so archiving or trashing the wrong thread costs one key.
 */
export interface ThreadNotice {
  id: number;
  text: string;
  /** Set until the notice goes away. */
  until: number;
  places: Record<string, ThreadPlace>;
  /** The thread that was open and had to close. */
  open?: string;
}

export const NOTICE_MS = 10_000;
const MAX_NOTICES = 8;
/** Pinning is seen at once and done again with one click. */
const QUIET = new Set<ThreadStep['kind']>(['pin', 'unpin', 'back']);

let notices: readonly ThreadNotice[] = [];
let typed = false;
let nextId = 1;
const listeners = new Set<() => void>();
function put(next: readonly ThreadNotice[]) {
  notices = next;
  for (const listener of listeners) listener();
}
if (typeof window !== 'undefined') window.addEventListener('input', () => { typed = true; }, true);

const threads = (amount: number) => `${amount} ${amount === 1 ? 'thread' : 'threads'}`;
function sentence(step: ThreadStep, what: string) {
  switch (step.kind) {
    case 'archive': return `Archived ${what}`;
    case 'restore': return `Restored ${what}`;
    case 'trash': return `Moved ${what} to Trash`;
    case 'settle': return `Settled ${what}`;
    case 'reopen': return `Reopened ${what}`;
    case 'snooze': return `Snoozed ${what}${step.until ? ` until ${formatDateTime(step.until)}` : ''}`;
    case 'wake': return `Woke ${what}`;
    case 'pin': return `Pinned ${what}`;
    case 'unpin': return `Unpinned ${what}`;
    case 'back': return '';
  }
}

/** `title` names the thread when there is only one. `waiting` threads were left out, because they need the person first. */
export async function moveThreads(ids: readonly string[], step: ThreadStep, { title, open, waiting = 0 }: { title?: string; open?: string; waiting?: number } = {}): Promise<WorkspaceIndex> {
  const { index, before, busy } = await api.moveThreads(ids, step);
  const moved = Object.keys(before).length;
  if (moved && (!QUIET.has(step.kind) || moved > 1 && step.kind !== 'back')) {
    const what = moved === 1 && title ? `“${title}”` : threads(moved);
    const stayed = [busy.length && `${threads(busy.length)} still working`, waiting && `${threads(waiting)} waiting for you`].filter(Boolean).join(' and ');
    typed = false;
    put([...notices, { id: nextId++, text: sentence(step, what) + (stayed && `. ${stayed} stayed.`), until: Date.now() + NOTICE_MS, places: before, ...(open && before[open] && { open }) }].slice(-MAX_NOTICES));
  }
  return index;
}

/** The newest move that can still be undone. */
export function latestNotice(now = Date.now()): ThreadNotice | null {
  return [...notices].reverse().find(notice => notice.until > now) ?? null;
}
export function dismissNotice(id: number) { put(notices.filter(notice => notice.id !== id)); }
/** The notice stays while it is looked at. */
export function keepNotices(now = Date.now()) { put(notices.map(notice => (notice.until > now ? { ...notice, until: now + NOTICE_MS } : notice))); }

export async function undoMove(notice: ThreadNotice): Promise<WorkspaceIndex> {
  const index = await moveThreads(Object.keys(notice.places), { kind: 'back', places: notice.places });
  dismissNotice(notice.id);
  return index;
}

/** The shortcut belongs to the moved thread until the person writes something. */
export function undoWaits() { return !typed && latestNotice() !== null; }

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useNotices() { return useSyncExternalStore(subscribe, () => notices); }
/** For tests. */
export function clearNotices() { typed = false; put([]); }
