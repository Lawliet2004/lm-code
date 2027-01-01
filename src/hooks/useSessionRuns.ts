import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContextUsage, Message, ToolApproval } from '../lib/types';

export interface FollowUp {
  content: string;
  steer: boolean;
}

export interface SessionRun {
  followUps: FollowUp[];
  queuePaused: boolean;
  queueWarning?: string;
  queueRestored?: boolean;
  messages: Message[];
  generating: boolean;
  error: string;
  notice: string;
  activity: { state?: string; activity?: string } | null;
  context?: ContextUsage;
  approvals: ToolApproval[];
  unread: boolean;
  planMode: boolean;
  /** A scheduled task works here and tells the user about it itself. */
  scheduled?: boolean;
}

export const EMPTY_SESSION_RUN: SessionRun = Object.freeze({ followUps: [], queuePaused: false, messages: [], generating: false, error: '', notice: '', activity: null, approvals: [], unread: false, planMode: false });

export const emptySessionRun = (): SessionRun => ({ followUps: [], queuePaused: false, messages: [], generating: false, error: '', notice: '', activity: null, approvals: [], unread: false, planMode: false });

const QUEUE_KEY = 'lmcode:queue:';

function restoreRun(id: string): SessionRun {
  const run = emptySessionRun();
  if (id.startsWith('new:')) return run;
  try {
    const raw = localStorage.getItem(QUEUE_KEY + id);
    if (!raw) return run;
    const items = JSON.parse(raw);
    if (Array.isArray(items) && items.every(item => typeof item?.content === 'string' && typeof item.steer === 'boolean')) {
      run.followUps = items;
      run.queuePaused = items.length > 0;
      run.queueRestored = run.queuePaused;
    }
  } catch { /* Storage is optional. */ }
  return run;
}

function persistQueue(id: string, run: SessionRun): SessionRun {
  if (id.startsWith('new:')) return run;
  const key = QUEUE_KEY + id;
  try {
    if (run.followUps.length) localStorage.setItem(key, JSON.stringify(run.followUps));
    else localStorage.removeItem(key);
    return { ...run, queueWarning: undefined };
  } catch {
    try { localStorage.removeItem(key); } catch { /* blocked storage */ }
    return { ...run, queueWarning: 'This queue is only available until you close the app.' };
  }
}

function loadPersistedRuns(): Record<string, SessionRun> {
  const runs: Record<string, SessionRun> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(QUEUE_KEY)) continue;
      const id = key.slice(QUEUE_KEY.length);
      if (!id || id.startsWith('new:')) continue;
      const run = restoreRun(id);
      if (run.followUps.length) runs[id] = run;
    }
  } catch { /* Storage is optional. */ }
  return runs;
}

/** Updates are addressed to the originating conversation, including while it
 * is hidden. The ref is authoritative inside async stream callbacks. */
export function useSessionRuns() {
  const [runs, setRuns] = useState<Record<string, SessionRun>>(loadPersistedRuns);
  const current = useRef<Record<string, SessionRun>>(runs);
  // Keep transient streaming message arrays in a ref rather than React state:
  // JSX never reads `sessions.runs[id].messages` (Chat renders `messages` from
  // App), so updating `messages` at 60fps should never trigger App/Sidebar re-renders.
  const messageStore = useRef<Map<string, Message[]>>(new Map());
  const get = useCallback((id: string): SessionRun => {
    const base = current.current[id];
    const msgs = messageStore.current.get(id);
    if (!base) {
      return msgs?.length ? { ...EMPTY_SESSION_RUN, messages: msgs } : EMPTY_SESSION_RUN;
    }
    return msgs !== undefined ? { ...base, messages: msgs } : base;
  }, []);
  const update = useCallback((id: string, change: Partial<SessionRun> | ((run: SessionRun) => SessionRun)) => {
    const existed = Object.prototype.hasOwnProperty.call(current.current, id);
    const basePrev = current.current[id] ?? restoreRun(id);
    const prevMsgs = messageStore.current.get(id) ?? basePrev.messages;
    const previous = prevMsgs === basePrev.messages ? basePrev : { ...basePrev, messages: prevMsgs };
    let next = typeof change === 'function' ? change(previous) : { ...previous, ...change };
    if (next === previous) return;
    if (next.queueRestored && (!next.queuePaused || !next.followUps.length)) next = { ...next, queueRestored: false };
    if (previous.followUps !== next.followUps) next = persistQueue(id, next);
    // A settled transcript is already displayed by App and reloaded from
    // SQLite on selection. Retain only the state needed for background runs.
    if (previous.generating && !next.generating && next.messages.length) {
      next = { ...next, messages: [] };
    }
    if (next.messages !== prevMsgs) {
      if (next.messages.length) messageStore.current.set(id, next.messages);
      else messageStore.current.delete(id);
    }
    if (
      existed &&
      next.followUps === previous.followUps &&
      next.queuePaused === previous.queuePaused &&
      next.queueWarning === previous.queueWarning &&
      next.queueRestored === previous.queueRestored &&
      next.generating === previous.generating &&
      next.error === previous.error &&
      next.notice === previous.notice &&
      next.context === previous.context &&
      next.approvals === previous.approvals &&
      next.unread === previous.unread &&
      next.planMode === previous.planMode &&
      next.activity?.state === previous.activity?.state &&
      next.activity?.activity === previous.activity?.activity &&
      (next.activity === null) === (previous.activity === null)
    ) {
      return;
    }
    const stored = next.messages.length ? { ...next, messages: [] } : next;
    current.current = { ...current.current, [id]: stored };
    setRuns(current.current);
  }, []);
  const move = useCallback((from: string, to: string) => {
    const movedMsgs = messageStore.current.get(from);
    if (movedMsgs !== undefined) {
      messageStore.current.set(to, movedMsgs);
      messageStore.current.delete(from);
    }
    const next = { ...current.current, [to]: current.current[from] ?? emptySessionRun() };
    if (next[to].followUps.length) next[to] = persistQueue(to, next[to]);
    delete next[from]; current.current = next; setRuns(next);
  }, []);
  const forget = useCallback((ids: string | string[]) => {
    const next = { ...current.current };
    let changed = false;
    for (const id of typeof ids === 'string' ? [ids] : ids) {
      if (!next[id] || next[id].generating) continue;
      if (next[id].followUps.length) persistQueue(id, emptySessionRun());
      messageStore.current.delete(id);
      delete next[id];
      changed = true;
    }
    if (changed) { current.current = next; setRuns(next); }
  }, []);
  /** Another window owned this queue. Read what it left behind. */
  const reloadQueue = useCallback((id: string) => {
    const { followUps, queuePaused, queueRestored } = restoreRun(id);
    const run = current.current[id] ?? emptySessionRun();
    current.current = { ...current.current, [id]: { ...run, followUps, queuePaused, queueRestored } };
    setRuns(current.current);
  }, []);
  // Only another window's writes raise this event, and only for a thread it owns.
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || !event.key?.startsWith(QUEUE_KEY)) return;
      const id = event.key.slice(QUEUE_KEY.length);
      if (id && !current.current[id]?.generating) reloadQueue(id);
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [reloadQueue]);
  const markAllRead = useCallback((ids?: readonly string[]) => {
    let changed = false;
    const next = { ...current.current };
    for (const [id, run] of Object.entries(next)) {
      if (run.unread && (!ids || ids.includes(id))) {
        next[id] = { ...run, unread: false };
        changed = true;
      }
    }
    if (!changed) return;
    current.current = next;
    setRuns(next);
  }, []);
  return { runs, get, update, move, forget, reloadQueue, markAllRead };
}
