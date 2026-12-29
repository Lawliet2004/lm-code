import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { partitionActivity } from '../lib/activity';
import type { Message, SessionEvent } from '../lib/types';

interface Grouping {
  messages: Message[];
  turns: Message[][];
  ids: string[];
  events: SessionEvent[];
  activity: SessionEvent[][];
  newerUnloaded: boolean;
}

/** Keep the completed turn objects and event partitions stable while streaming. */
export function groupTranscript(messages: Message[], events: SessionEvent[], prior?: Grouping, newerUnloaded = false): Grouping {
  const last = prior?.turns[prior.turns.length - 1];
  const offset = prior && last ? prior.messages.length - last.length : 0;
  if (prior && last && messages.length === prior.messages.length &&
      (messages === prior.messages || messages.every((m, i) => {
        const old = prior.messages[i];
        return old === m || (i >= offset && old.id === m.id && old.createdAt === m.createdAt && old.role === m.role);
      }))) {
    let turns = prior.turns;
    if (messages !== prior.messages) {
      turns = turns.slice();
      turns[turns.length - 1] = messages.slice(offset);
    }
    if (events === prior.events && newerUnloaded === prior.newerUnloaded) return { messages, turns, ids: prior.ids, events, activity: prior.activity, newerUnloaded };
    return { messages, turns, ids: prior.ids, events, activity: groupEvents(turns, events, prior, newerUnloaded), newerUnloaded };
  }
  const turns: Message[][] = [];
  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push([]);
    turns[turns.length - 1].push(message);
  }
  turns.forEach((turn, index) => {
    const old = prior?.turns[index];
    if (old && old.length === turn.length && turn.every((m, i) => old[i] === m)) turns[index] = old;
  });
  return { messages, turns, ids: turns.map(turn => turn[0].id), events, activity: groupEvents(turns, events, prior, newerUnloaded), newerUnloaded };
}

function groupEvents(turns: Message[][], events: SessionEvent[], prior: Grouping | undefined, newerUnloaded: boolean) {
  return partitionActivity(turns, events, newerUnloaded).map((group, index) => {
    const old = prior?.activity[index];
    return old && old.length === group.length && group.every((event, i) => old[i] === event) ? old : group;
  });
}

const PAGE = 60;

export function useTranscript(messages: Message[], events: SessionEvent[], conversation: string,
  hit: string | null | undefined, viewport: RefObject<HTMLDivElement | null>, newerUnloaded = false) {
  const prior = useRef<Grouping | undefined>(undefined);
  const grouped = useMemo(() => groupTranscript(messages, events, prior.current, newerUnloaded), [messages, events, newerUnloaded]);
  useLayoutEffect(() => { prior.current = grouped; }, [grouped]);
  const { turns, activity } = grouped;
  const [windowStart, setStart] = useState<{ conversation: string; index: number }>();
  const anchor = useRef<{ top: number; height: number; from: Message | undefined; conversation: string; index: number } | null>(null);
  const latestPage = Math.max(0, turns.length - PAGE);
  const initial = windowStart?.conversation === conversation ? Math.min(windowStart.index, latestPage) : latestPage;
  const match = hit ? turns.findIndex(turn => turn.some(message => message.id === hit)) : -1;
  const first = match < 0 ? initial : Math.min(initial, match);
  useLayoutEffect(() => {
    if (turns.length && (windowStart?.conversation !== conversation || first !== windowStart.index)) {
      setStart({ conversation, index: first });
    }
    const el = viewport.current;
    const saved = anchor.current;
    if (saved && saved.conversation === conversation && el) {
      if (saved.index === first && saved.from === messages[0]) return;
      el.scrollTop = saved.top + el.scrollHeight - saved.height;
    }
    anchor.current = null;
  }, [conversation, first, turns.length, viewport, windowStart, messages]);
  function showEarlier() {
    const el = viewport.current;
    if (el) anchor.current = { top: el.scrollTop, height: el.scrollHeight, from: messages[0], conversation, index: first };
    setStart({ conversation, index: Math.max(0, first - PAGE) });
  }
  const reveal = useCallback((index: number) => setStart({ conversation, index }), [conversation]);
  return { turns, ids: grouped.ids, activity, first, showEarlier, reveal };
}
