import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { api, errorMessage } from '../lib/api';
import { indexMessages, messageRanges, paintMatches } from '../lib/findRanges';
import type { Message } from '../lib/types';

interface Match { messageId: string; count: number }

/** The message and the occurrence inside it for a position in the whole thread. */
export function matchAt(matches: Match[], index: number) {
  for (const { messageId, count } of matches) {
    if (index < count) return { messageId, nth: index };
    index -= count;
  }
}

/** Start at the reader's place: the next match on or below it, else the last one. */
export function startingMatch(matches: Match[], loaded: string[], firstVisible: number) {
  const order = new Map(loaded.map((id, index) => [id, index]));
  let before = 0;
  for (const { messageId, count } of matches) {
    const at = order.get(messageId);
    if (at !== undefined && at >= firstVisible) return before;
    before += count;
  }
  return Math.max(0, before - 1);
}

const OUTSIDE = '.terminal-host, .cm-editor, .workspace-panel, dialog, [role="dialog"]';
const FRAMES = 40;

/** Finds text anywhere in the thread, including pages that are not loaded. */
export function useFindInThread({ conversationKey, turns, busy, paging, viewport, content, request, showTurn, openTranscript }: {
  conversationKey: string;
  turns: Message[][];
  /** The thread is loading or a reply is being written. Its pages stay put. */
  busy: boolean;
  /** A page of messages is being read. */
  paging: boolean;
  viewport: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  /** Changes when another part of the app asks to open find. */
  request: number;
  showTurn: (index: number) => void;
  openTranscript?: (around?: string) => Promise<unknown>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; matches: Match[] }>();
  const [index, setIndex] = useState(0);
  /** Counts requests to go to a match, so the only match can be revisited. */
  const [jump, setJump] = useState(0);
  const [error, setError] = useState('');
  const text = query.trim();
  const matches = result && result.query === text ? result.matches : undefined;
  const total = useMemo(() => matches?.reduce((sum, match) => sum + match.count, 0) ?? 0, [matches]);
  const active = matches ? matchAt(matches, index) : undefined;
  const turnIndex = active ? turns.findIndex(turn => turn.some(message => message.id === active.messageId)) : -1;
  const available = conversationKey !== 'new';

  const show = useCallback(() => {
    setOpen(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  }, []);
  const close = useCallback(() => { setOpen(false); setQuery(''); setResult(undefined); setError(''); }, []);
  useEffect(() => close(), [conversationKey, close]);

  const handled = useRef(request);
  useEffect(() => {
    if (request === handled.current) return;
    handled.current = request;
    if (available) show();
  }, [request, available, show]);

  useEffect(() => {
    if (!available) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'f') return;
      if (document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest(OUTSIDE))) return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [available, show]);

  // A finished reply may contain the text, so search again when it is saved.
  const latest = useRef({ turns, index, matches });
  latest.current = { turns, index, matches };
  useEffect(() => {
    if (!open || !text || !available) return;
    let disposed = false;
    const timer = setTimeout(() => {
      api.findInConversation(conversationKey, text).then(found => {
        if (disposed) return;
        const previous = latest.current.matches && matchAt(latest.current.matches, latest.current.index);
        const kept = previous && found.findIndex(match => match.messageId === previous.messageId);
        setError('');
        setResult({ query: text, matches: found });
        if (previous && kept !== undefined && kept >= 0) {
          setIndex(found.slice(0, kept).reduce((sum, match) => sum + match.count, 0) + Math.min(previous.nth, found[kept].count - 1));
          return;
        }
        const top = viewport.current?.getBoundingClientRect().top ?? 0;
        const visible = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])
          .find(node => node.getBoundingClientRect().bottom > top)?.dataset.messageId;
        const loaded = latest.current.turns.flat().map(message => message.id);
        setIndex(startingMatch(found, loaded, visible ? Math.max(0, loaded.indexOf(visible)) : 0));
      }).catch(e => { if (!disposed) { setResult(undefined); setError(errorMessage(e)); } });
    }, 150);
    return () => { disposed = true; clearTimeout(timer); };
  }, [open, text, available, conversationKey, busy, viewport, content]);

  // Load the page that holds the match, then bring its turn into the document.
  const messageId = active?.messageId;
  const nth = active?.nth ?? 0;
  const unloaded = Boolean(messageId) && turnIndex < 0;
  const openRef = useRef(openTranscript);
  openRef.current = openTranscript;
  const requested = useRef('');
  useEffect(() => {
    if (!open || !messageId || !unloaded) { requested.current = ''; return; }
    // One read for each match. A failed one is reported, not repeated.
    if (busy || paging || requested.current === messageId) return;
    requested.current = messageId;
    void openRef.current?.(messageId);
  }, [open, messageId, unloaded, busy, paging, jump]);

  const showRef = useRef(showTurn);
  showRef.current = showTurn;
  const reached = useRef('');
  const paint = useCallback(() => {
    const root = content.current;
    if (!root || !matches) { paintMatches([]); return undefined; }
    // A thread can hold hundreds of matches, but only a few rows are rendered.
    const rendered = indexMessages(root);
    let range: Range | undefined;
    const all = matches.flatMap(match => {
      const ranges = messageRanges(rendered, match.messageId, text);
      if (match.messageId === messageId) range = ranges[Math.min(nth, ranges.length - 1)];
      return ranges;
    });
    paintMatches(all, range);
    const own = messageId ? rendered.get(messageId) : undefined;
    return { range, article: own?.find(node => node.dataset.messageId === messageId) };
  }, [content, matches, text, messageId, nth]);

  useEffect(() => {
    if (!open || !messageId || turnIndex < 0) return;
    const target = `${text}\0${messageId}\0${nth}`;
    // Streaming and paging move turns. Scroll once for each match chosen.
    if (reached.current === target) return;
    showRef.current(turnIndex);
    let frame = 0;
    let tries = 0;
    const bringIntoView = () => {
      const scroller = viewport.current;
      if (!scroller) return;
      const { range, article } = paint() ?? {};
      // Rows, code and collapsed work can take a few frames to render.
      if (!range && ++tries < FRAMES) { frame = requestAnimationFrame(bringIntoView); return; }
      const place = range?.getBoundingClientRect?.() ?? article?.getBoundingClientRect();
      if (!place) return;
      const box = scroller.getBoundingClientRect();
      if (place.top < box.top + 56 || place.bottom > box.bottom - 24) {
        range?.startContainer.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const now = range?.getBoundingClientRect?.() ?? place;
        scroller.scrollTop += now.top - box.top - box.height / 3;
        // Measured rows replace estimates after the jump, so look again.
        if (++tries < FRAMES + 3) { frame = requestAnimationFrame(bringIntoView); return; }
      }
      reached.current = target;
    };
    frame = requestAnimationFrame(bringIntoView);
    return () => cancelAnimationFrame(frame);
  }, [open, text, messageId, nth, turnIndex, paint, viewport, content, jump]);

  // Rows mount while scrolling and text streams in. Keep both highlighted.
  useEffect(() => {
    const root = content.current;
    if (!open || !root || !matches) { paintMatches([]); return; }
    let frame: number | undefined;
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(() => { frame = undefined; paint(); });
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    paint();
    return () => { observer.disconnect(); if (frame !== undefined) cancelAnimationFrame(frame); paintMatches([]); };
  }, [open, matches, paint, content]);

  useEffect(() => { if (!open) reached.current = ''; }, [open]);

  const move = useCallback((step: number) => {
    if (!total) return;
    reached.current = '';
    requested.current = '';
    setJump(current => current + 1);
    setIndex(current => (current + step + total) % total);
  }, [total]);

  const status = error ? error
    : !text ? ''
    : !matches ? 'Searching…'
    : !total ? 'No matches'
    : unloaded && busy ? `${index + 1} of ${total} · Opens when the response finishes`
    : `${index + 1} of ${total}`;
  return {
    open, close, query, setQuery, status, input, total, failed: Boolean(error),
    next: () => move(1), previous: () => move(-1),
    /** The loaded turn holding the current match, whose folded work must open. */
    turnIndex: open ? turnIndex : -1,
    text: open ? text : '',
  };
}
