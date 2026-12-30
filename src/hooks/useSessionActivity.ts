import { useEffect, useRef, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import type { SessionEvent } from '../lib/types';
import { subscribeTurnItems } from '../lib/turnItems';

const MAX_OPENING_PAGES = 16;
function startsWithWholeTurn(events: SessionEvent[]) {
  const runId = events[0]?.runId;
  return events.some(event => event.eventType === 'turn_start' && event.runId === runId);
}

export function useSessionActivity(conversationId: string, generating: boolean) {
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const generatingRef = useRef(generating);
  generatingRef.current = generating;
  const previousGenerating = useRef(generating);
  const reload = useRef<(() => void) | null>(null);
  const loadEarlier = useRef<(() => void) | null>(null);
  useEffect(() => {
    let disposed = false, loading = false, queued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = 0;
    let initial = true;
    let earlier: number | undefined;
    let readingEarlier = false;
    setEvents([]);
    setHasEarlier(false);
    setLoadingEarlier(false);
    setHistoryError('');
    if (!nativeAvailable || conversationId === 'new' || !api.getSessionEvents) return;
    const pageSize = 500;
    // IPC and recovery polling deliver the same immutable journal entries.
    // Avoid sorting the entire turn for every token or duplicate delivery.
    const seen = new Set<number>();
    const merge = (batch: SessionEvent[]) => {
      const fresh = batch.filter(event => {
        if (seen.has(event.seq)) return false;
        seen.add(event.seq);
        return true;
      });
      if (!fresh.length) return;
      setEvents(current => {
        const next = current.concat(fresh);
        return (!current.length || current[current.length - 1].seq < fresh[0].seq)
          && fresh.every((event, index) => !index || fresh[index - 1].seq < event.seq)
          ? next : next.sort((a, b) => a.seq - b.seq);
      });
    };
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let notificationTimer: ReturnType<typeof setTimeout> | undefined;
    const buffered: SessionEvent[] = [];
    function flush() {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!disposed && buffered.length) merge(buffered.splice(0));
    }
    const receiveEarlier = (batch: SessionEvent[]) => {
      const first = batch[0]?.seq;
      earlier = batch.length >= pageSize && first > 1 ? first : undefined;
      setHasEarlier(earlier !== undefined);
    };
    loadEarlier.current = async () => {
      if (disposed || readingEarlier || earlier === undefined) return;
      readingEarlier = true;
      setLoadingEarlier(true);
      setHistoryError('');
      try {
        const batch = await api.getSessionEvents(conversationId, null, pageSize, { beforeSeq: earlier });
        if (disposed) return;
        receiveEarlier(batch);
        if (batch.length) merge(batch);
      } catch {
        if (!disposed) setHistoryError('Earlier activity could not be loaded.');
      } finally {
        readingEarlier = false;
        if (!disposed) setLoadingEarlier(false);
      }
    };
    let lastRead = -Infinity;
    let hasPushListener = false;
    const pollDelay = () => hasPushListener ? 5000 : 750;
    async function load() {
      if (disposed) return;
      if (loading) { queued = true; return; }
      loading = true; clearTimeout(timer);
      lastRead = performance.now();
      let full = false, failed = false;
      try {
        let batch = initial ? await api.getSessionEvents(conversationId, null, pageSize, { latest: true })
          : await api.getSessionEvents(conversationId, cursor, pageSize);
        if (disposed) return;
        if (initial) {
          receiveEarlier(batch);
          // A turn missing its start cannot separate progress notes from the
          // answer, so read back to where the oldest loaded turn began.
          for (let page = 1; page < MAX_OPENING_PAGES && earlier !== undefined && !startsWithWholeTurn(batch); page++) {
            let older: SessionEvent[];
            try { older = await api.getSessionEvents(conversationId, null, pageSize, { beforeSeq: earlier }); }
            catch { break; }
            if (disposed) return;
            receiveEarlier(older);
            batch = older.concat(batch);
          }
        }
        full = !initial && batch.length === pageSize;
        initial = false;
        if (batch.length) {
          cursor = Math.max(cursor, batch[batch.length - 1].seq + 1);
          merge(batch);
        }
      } catch { failed = true; }
      finally {
        loading = false;
        if (!disposed && (queued || full || generatingRef.current)) {
          timer = setTimeout(() => void load(), queued || full ? 0 : failed ? 2000 : pollDelay());
          queued = false;
        }
      }
    }
    reload.current = () => void load();
    const stopItems = subscribeTurnItems(conversationId, event => {
      if (disposed) return;
      buffered.push(event);
      if (event.eventType === 'item.delta') {
        flushTimer ??= setTimeout(flush, 50);
      } else {
        flush();
      }
      const item = (event.payload as { item?: { kind?: unknown } } | null)?.item;
      if (event.eventType === 'item.started' && item?.kind === 'approval') void load();
    });
    let unlisten: (() => void) | undefined;
    // Subscribe before recovery loading. Both paths read the same committed
    // journal; polling also covers missed notifications and older backends.
    if (api.onSessionActivity) void api.onSessionActivity(conversationId, seq => {
      if (disposed || seq < cursor) return;
      if (!generatingRef.current) void load();
      // Read the first change at once, so a call keeps its row when it starts.
      // Then at most ten reads a second.
      else notificationTimer ??= setTimeout(() => {
        notificationTimer = undefined;
        void load();
      }, Math.max(0, 100 - (performance.now() - lastRead)));
    }).then(stop => {
      if (disposed) stop();
      else { unlisten = stop; hasPushListener = true; }
    }).catch(() => { /* Polling remains available. */ });
    void load();
    return () => { disposed = true; clearTimeout(flushTimer); clearTimeout(notificationTimer); stopItems(); unlisten?.(); clearTimeout(timer); reload.current = null; loadEarlier.current = null; };
  }, [conversationId]);
  useEffect(() => {
    if (previousGenerating.current === generating) return;
    previousGenerating.current = generating;
    reload.current?.();
  }, [generating]);
  return { events, hasEarlier, loadingEarlier, historyError, loadEarlier: () => loadEarlier.current?.() };
}

/** Duplicate delivery must not duplicate an operation or move it in the log. */
