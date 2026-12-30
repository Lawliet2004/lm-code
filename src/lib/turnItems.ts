import type { SessionEvent } from './types';

export type TurnItemKind = 'reasoning' | 'message' | 'tool' | 'plan' | 'approval' | 'subagent' | 'notice' | 'error' | 'compaction';
export type TurnItemStatus = 'running' | 'completed' | 'failed' | 'interrupted' | 'awaiting';
export interface TurnItem {
  id: string;
  runId: string;
  stepId?: string;
  round: number;
  kind: TurnItemKind;
  status: TurnItemStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  parentItemId?: string;
  payload: Record<string, unknown>;
  seq: number;
}

const kinds = new Set<TurnItemKind>(['reasoning', 'message', 'tool', 'plan', 'approval', 'subagent', 'notice', 'error', 'compaction']);
const statuses = new Set<TurnItemStatus>(['running', 'completed', 'failed', 'interrupted', 'awaiting']);
const terminalStatuses = new Set<TurnItemStatus>(['completed', 'failed', 'interrupted']);
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

interface IncrementalState {
  length: number;
  lastEvent: SessionEvent | undefined;
  firstEvent: SessionEvent | undefined;
  lastSeq: number;
  items: Map<string, TurnItem>;
  textChunks: Map<string, string[]>;
  seen: Set<string>;
}

const MAX_REDUCER_CACHE = 8;
const reducerCache: IncrementalState[] = [];

function applyTurnEvent(
  event: SessionEvent,
  items: Map<string, TurnItem>,
  textChunks: Map<string, string[]>,
  seen: Set<string>,
  dirtyTextIds: Set<string>,
): void {
  if (!event.eventType.startsWith('item.') || seen.has(event.id)) return;
  seen.add(event.id);
  const payload = record(event.payload);
  if (!payload) return;
  // Forked journals can outlive the original run row; SQLite then clears
  // the outer FK while the immutable item retains its original run ID.
  const outerRunId = event.runId ?? undefined;
  if (event.eventType === 'item.started') {
    const value = record(payload.item);
    if (!value || typeof value.id !== 'string' || !value.id || typeof value.runId !== 'string' || !value.runId ||
        (outerRunId !== undefined && value.runId !== outerRunId) ||
        !finite(value.round) || !Number.isInteger(value.round) || !finite(value.startedAt) ||
        !kinds.has(value.kind as TurnItemKind) || !statuses.has(value.status as TurnItemStatus) || items.has(value.id)) return;
    items.set(value.id, { id: value.id, runId: value.runId, stepId: event.stepId ?? undefined, round: value.round, kind: value.kind as TurnItemKind,
      status: value.status as TurnItemStatus, startedAt: value.startedAt, seq: event.seq,
      parentItemId: typeof value.parentItemId === 'string' ? value.parentItemId : undefined,
      payload: { ...(record(value.payload) ?? {}) } });
    const initialText = record(value.payload)?.text;
    if (typeof initialText === 'string') {
      textChunks.set(value.id, [initialText]);
      dirtyTextIds.add(value.id);
    }
    return;
  }
  if (typeof payload.itemId !== 'string') return;
  const current = items.get(payload.itemId);
  if (!current || (outerRunId !== undefined && current.runId !== outerRunId) || terminalStatuses.has(current.status)) return;
  if (event.eventType === 'item.delta') {
    const delta = record(payload.delta);
    if (typeof delta?.text === 'string') {
      const chunks = textChunks.get(current.id) ?? [];
      chunks.push(delta.text);
      textChunks.set(current.id, chunks);
      dirtyTextIds.add(current.id);
    }
  } else if (event.eventType === 'item.updated') {
    const update = record(payload.payload);
    if (update) {
      current.payload = { ...current.payload, ...update };
      if (typeof update.text === 'string') {
        textChunks.set(current.id, [update.text]);
        dirtyTextIds.add(current.id);
      }
    }
    if (statuses.has(payload.status as TurnItemStatus) && !terminalStatuses.has(payload.status as TurnItemStatus)) current.status = payload.status as TurnItemStatus;
  } else if (event.eventType === 'item.completed' && terminalStatuses.has(payload.status as TurnItemStatus)) {
    current.status = payload.status as TurnItemStatus;
    // History pages carry a finished item's text here instead of its deltas.
    if (typeof payload.text === 'string') {
      textChunks.set(current.id, [payload.text]);
      dirtyTextIds.add(current.id);
    }
    if (finite(payload.endedAt)) current.endedAt = payload.endedAt;
    if (finite(payload.durationMs)) current.durationMs = payload.durationMs;
  }
}

/** Reduce the same journal events delivered live or read on replay. Sorting
 * and event IDs make retries and out-of-order delivery deterministic.
 * Append-only live streams advance incrementally in O(delta) instead of O(E^2). */
export function reduceTurnItems(events: readonly SessionEvent[]): TurnItem[] {
  if (events.length === 0) return [];
  // Fast incremental path for append-only ordered streams.
  for (let idx = reducerCache.length - 1; idx >= 0; idx--) {
    const cached = reducerCache[idx];
    if (
      cached.length > 0 &&
      events.length >= cached.length &&
      events[0] === cached.firstEvent &&
      events[cached.length - 1] === cached.lastEvent
    ) {
      let strictlyOrdered = true;
      let prevSeq = cached.lastSeq;
      let prevId = cached.lastEvent?.id ?? '';
      for (let i = cached.length; i < events.length; i++) {
        const ev = events[i];
        if (ev.seq < prevSeq || (ev.seq === prevSeq && ev.id.localeCompare(prevId) < 0)) {
          strictlyOrdered = false;
          break;
        }
        prevSeq = ev.seq;
        prevId = ev.id;
      }
      if (strictlyOrdered) {
        const dirtyTextIds = new Set<string>();
        for (let i = cached.length; i < events.length; i++) {
          applyTurnEvent(events[i], cached.items, cached.textChunks, cached.seen, dirtyTextIds);
        }
        for (const id of dirtyTextIds) {
          const item = cached.items.get(id);
          const chunks = cached.textChunks.get(id);
          if (item && chunks) {
            const joined = chunks.join('');
            cached.textChunks.set(id, [joined]);
            item.payload = { ...item.payload, text: joined };
          }
        }
        cached.length = events.length;
        cached.lastEvent = events[events.length - 1];
        cached.lastSeq = cached.lastEvent.seq;
        return [...cached.items.values()].map(item => ({ ...item, payload: { ...item.payload } })).sort((a, b) => a.seq - b.seq);
      }
    }
  }

  const items = new Map<string, TurnItem>();
  const textChunks = new Map<string, string[]>();
  const seen = new Set<string>();
  const alreadyOrdered = events.every((event, index) => index === 0 || events[index - 1].seq < event.seq ||
    events[index - 1].seq === event.seq && events[index - 1].id.localeCompare(event.id) <= 0);
  const ordered = alreadyOrdered ? events : [...events].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
  const dirtyTextIds = new Set<string>();
  for (const event of ordered) {
    applyTurnEvent(event, items, textChunks, seen, dirtyTextIds);
  }
  for (const [id, chunks] of textChunks) {
    const joined = chunks.join('');
    textChunks.set(id, [joined]);
    items.get(id)!.payload.text = joined;
  }
  if (alreadyOrdered) {
    if (reducerCache.length >= MAX_REDUCER_CACHE) reducerCache.shift();
    reducerCache.push({
      length: events.length,
      firstEvent: events[0],
      lastEvent: events[events.length - 1],
      lastSeq: events[events.length - 1].seq,
      items,
      textChunks,
      seen,
    });
  }
  return [...items.values()].map(item => ({ ...item, payload: { ...item.payload } })).sort((a, b) => a.seq - b.seq);
}

const listeners = new Map<string, Set<(event: SessionEvent) => void>>();
export function publishTurnItem(event: SessionEvent) {
  if (!event.eventType.startsWith('item.')) return;
  for (const listener of listeners.get(event.conversationId) ?? []) listener(event);
}
export function subscribeTurnItems(conversationId: string, listener: (event: SessionEvent) => void) {
  const group = listeners.get(conversationId) ?? new Set();
  group.add(listener); listeners.set(conversationId, group);
  return () => { group.delete(listener); if (!group.size) listeners.delete(conversationId); };
}
