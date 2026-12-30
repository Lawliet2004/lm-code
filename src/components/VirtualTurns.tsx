import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { turnKey } from '../lib/turnKeys';
import type { Message } from '../lib/types';

const ESTIMATE = 280;
const BUFFER = 5;

export function indexAt(edges: number[], y: number) {
  let lo = 0;
  let hi = edges.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (edges[mid] <= y) lo = mid;
    else hi = mid;
  }
  return lo;
}

export type TurnWindow = { show: (index: number) => void };

interface Props {
  ref: Ref<TurnWindow>;
  viewport: RefObject<HTMLDivElement | null>;
  turns: Message[][];
  ids: string[];
  first: number;
  hit?: string | null;
  targetId?: string;
  onHitShown?: (id: string) => void;
  children: (turn: Message[], index: number) => ReactNode;
}

// Keyed by conversation in Chat. Keep measured heights across page prepends,
// but release the entire cache when the user leaves this conversation.
export function VirtualTurns({ ref, viewport, turns, ids, first, hit, targetId = hit ?? undefined, onHitShown, children }: Props) {
  const [sizes] = useState(() => new Map<string, number>());
  const [revision, remeasure] = useState(0);
  const count = turns.length;
  const enabled = count - first > 32;
  const match = hit ? turns.findIndex(turn => turn.some(row => row.id === hit)) : -1;
  const [range, setRange] = useState({ start: Math.max(0, count - 14), end: count, pins: [] as number[] });
  const edges = useMemo(() => {
    const values = [0];
    if (enabled) for (let i = first; i < count; i++) {
      values.push(values[values.length - 1] + (sizes.get(ids[i]) ?? ESTIMATE));
    }
    return values;
  }, [count, enabled, first, sizes, ids, revision]);

  const start = enabled ? Math.max(first, Math.min(count - 1, range.start)) : first;
  const end = enabled ? Math.min(count, Math.max(start + 1, range.end)) : count;
  useImperativeHandle(ref, () => ({
    show(index) {
      setRange(prev => ({ start: index - BUFFER, end: index + 12, pins: prev.pins }));
    },
  }), []);

  useLayoutEffect(() => {
    if (match >= first && enabled) setRange(prev => ({ ...prev, start: match - BUFFER, end: match + 12 }));
  }, [match, first, enabled]);

  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const firstRef = useRef(first);
  firstRef.current = first;
  const countRef = useRef(count);
  countRef.current = count;
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const observerRef = useRef<ResizeObserver | null>(null);
  const rowRefs = useRef(new Set<HTMLElement>());
  const scheduleRef = useRef<() => void>(() => {});

  useEffect(() => {
    const scroll = viewport.current;
    if (!scroll || !enabled) return;
    const getList = () => scroll.querySelector<HTMLElement>('.virtual-turns');
    const offset = (list: HTMLElement) => scroll.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const update = () => {
      const list = getList();
      if (!list || !scroll.clientHeight) return;
      const curEdges = edgesRef.current;
      const curFirst = firstRef.current;
      const curCount = countRef.current;
      const y = offset(list);
      const from = Math.max(curFirst, curFirst + indexAt(curEdges, y) - BUFFER);
      const to = Math.min(curCount, curFirst + indexAt(curEdges, y + scroll.clientHeight) + BUFFER + 1);
      const pins: number[] = [];
      for (const row of rowRefs.current) {
        if (row.contains(document.activeElement) || row.querySelector('dialog[open], .message-user-bubble-editing')) {
          pins.push(Number(row.dataset.turnIndex));
        }
      }
      pins.sort((a, b) => a - b);
      setRange(old => old.start === from && old.end === to && old.pins.join() === pins.join()
        ? old : { start: from, end: to, pins });
    };
    let frame: number | undefined;
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; update(); });
    };
    scheduleRef.current = schedule;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
      const list = getList();
      if (!list) return;
      const curEdges = edgesRef.current;
      const curFirst = firstRef.current;
      const curIds = idsRef.current;
      const y = offset(list);
      let correction = 0;
      let changed = false;
      for (const entry of entries) {
        const row = entry.target as HTMLElement;
        if (row === scroll) { schedule(); continue; }
        const i = Number(row.dataset.turnIndex);
        const height = entry.contentRect.height;
        if (!height || !list.contains(row)) continue;
        const id = curIds[i];
        const before = sizes.get(id) ?? ESTIMATE;
        if (height === before) continue;
        sizes.set(id, height);
        if (curEdges[i - curFirst + 1] <= y) correction += height - before;
        changed = true;
      }
      if (correction) scroll.scrollTop += correction;
      if (changed) remeasure(value => value + 1);
    });
    observerRef.current = observer;
    observer?.observe(scroll);
    for (const row of rowRefs.current.values()) observer?.observe(row);
    scroll.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      observerRef.current = null;
      scroll.removeEventListener('scroll', schedule);
    };
  }, [viewport, enabled, sizes]);

  useEffect(() => {
    if (enabled) scheduleRef.current();
  }, [enabled, first, count, match]);

  // A stable callback avoids detaching and re-observing every mounted row on
  // each streamed token. Read its live index because prepends move keyed rows.
  const attachRow = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    const rows = rowRefs.current;
    rows.add(row);
    observerRef.current?.observe(row);
    return () => {
      observerRef.current?.unobserve?.(row);
      rows.delete(row);
    };
  }, []);

  // The parent can finish loading before the lazy renderer commits the rows.
  // Reveal from inside its Suspense boundary and only in this chat viewport.
  useEffect(() => {
    const root = viewport.current;
    if (!root || !hit || !onHitShown || match < first) return;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find(node => node.dataset.messageId === targetId)
      ?? Array.from(root.querySelectorAll<HTMLElement>('[data-search-turn]'))
        .find(node => node.dataset.searchTurn === targetId);
    if (!target) return;
    target.scrollIntoView({ block: 'center' });
    target.classList.add('search-highlight');
    window.setTimeout(() => target.classList.remove('search-highlight'), 2400);
    onHitShown(hit);
  }, [viewport, hit, targetId, onHitShown, match, first]);

  if (!enabled) return turns.slice(first).map((turn, i) => children(turn, first + i));
  const mounted = new Set([count - 1, match, ...range.pins]);
  for (let i = start; i < end; i++) mounted.add(i);
  const rows: ReactNode[] = [];
  let cursor = first;
  for (const index of [...mounted].sort((a, b) => a - b)) {
    if (index < first || index >= count) continue;
    if (index > cursor) rows.push(<div aria-hidden="true" key={'gap-' + cursor} style={{ height: edges[index - first] - edges[cursor - first] }} />);
    const turn = turns[index];
    rows.push(<div key={'turn-' + turnKey(turn[0].id)} ref={attachRow} data-turn-index={index}>{children(turn, index)}</div>);
    cursor = index + 1;
  }
  return <div className="virtual-turns">{rows}</div>;
}
