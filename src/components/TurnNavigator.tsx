import { flushSync } from 'react-dom';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { promptPreviewText } from '../lib/attachments';
import { quotePreviewText } from '../lib/quotes';
import type { Message, SessionEvent } from '../lib/types';
import { activitySegments } from '../lib/activityTools';

interface Props {
  turns: Message[][];
  activity: SessionEvent[][];
  scrollRef: RefObject<HTMLDivElement | null>;
  messagesRef: RefObject<HTMLDivElement | null>;
  first?: number;
  reveal?: (index: number) => void;
  onNavigate: (target: HTMLElement) => void;
}

interface Preview { index: number; prompt: string }

// Use just the leading prose. Long code blocks, links and Markdown punctuation
// shouldn't crowd out the actual question or the outcome.
function excerpt(text: string, limit: number) {
  const prose = text.slice(0, 2048)
    .replace(/(?:^|\n) *(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n *\1|$)/g, ' ')
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+\.)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '');
  return quotePreviewText(prose, limit);
}

function answerPreview(turn: Message[], events: SessionEvent[]) {
  const replies = turn.filter(message => message.role === 'assistant');
  const reply = replies[replies.length - 1];
  if (!reply) return '';
  if (reply.presentation?.format === 'openui') return excerpt(reply.presentation.sourceText, 150);
  let text = reply.content;
  if (replies.length === 1) {
    for (const segment of activitySegments(events, text)) {
      text = text.trimStart().slice(segment.content.length);
    }
  }
  return excerpt(text, 150);
}

// Only probe the turns around the reading position, even in a long thread.
function readingIndex(scroll: HTMLElement, prompts: HTMLCollectionOf<Element>, count: number) {
  if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1) return count - 1;
  const line = scroll.getBoundingClientRect().top + Math.min(100, scroll.clientHeight * 0.25);
  let start = 0;
  let end = count;
  while (start + 1 < end) {
    const mid = Math.floor((start + end) / 2);
    if (prompts[mid].getBoundingClientRect().top <= line) start = mid;
    else end = mid;
  }
  return start;
}

export const TurnNavigator = memo(function TurnNavigator({ turns, activity, scrollRef, messagesRef, onNavigate, first = 0, reveal }: Props) {
  // A restored transcript can begin with assistant or tool history.
  const offset = turns[0]?.[0].role === 'user' ? 0 : 1;
  const count = turns.length - offset;
  const hidden = Math.max(0, first - offset);
  const [active, setActive] = useState(count - 1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewIndex = preview?.index;
  const previewId = useId();
  const answerId = useId();
  const track = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const selected = useRef<number | null>(null);
  const current = Math.min(active, count - 1);

  useEffect(() => {
    const scroll = scrollRef.current;
    const messages = messagesRef.current;
    if (!scroll || !messages || count < 2) return;
    // This live collection also follows replacement of the optimistic user row.
    // A saved, unsent request can only appear after the last of these prompts.
    const prompts = messages.getElementsByClassName('message-user');
    const update = () => {
      const virtual = messages.querySelector('.virtual-turns');
      const length = virtual ? virtual.getElementsByClassName('message-user').length : count - hidden;
      if (!length || prompts.length < length) return;
      const position = readingIndex(scroll, prompts, length);
      const index = virtual ? Number(prompts[position].closest<HTMLElement>('[data-turn-index]')?.dataset.turnIndex) - offset : hidden + position;
      // Multiple short turns may share the same bottom-clamped destination.
      const currentTarget = selected.current;
      const focused = document.activeElement;
      if (currentTarget !== null && currentTarget >= hidden && index === count - 1 && focused?.classList.contains('message-user') &&
          messages.contains(focused) && focused.getBoundingClientRect().top >= scroll.getBoundingClientRect().top) {
        setActive(currentTarget);
      } else {
        setActive(index);
      }
    };
    let frame: number | null = null;
    let dirty = false;
    const scheduleUpdate = () => {
      if (frame !== null) { dirty = true; return; }
      update();
      frame = requestAnimationFrame(() => {
        frame = null;
        if (dirty) { dirty = false; update(); }
      });
    };
    selected.current = null;
    update();
    scroll.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleUpdate);
    observer?.observe(scroll);
    observer?.observe(messages);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      scroll.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [count, hidden, scrollRef, messagesRef, offset]);

  useLayoutEffect(() => {
    const list = track.current;
    const rail = list?.parentElement;
    if (!list || !rail) return;
    const position = () => {
      const marker = list.children[previewIndex ?? current] as HTMLElement | undefined;
      if (!marker) return;
      if (previewIndex === undefined) {
        // Don't move targets under the pointer while someone is browsing.
        const top = marker.offsetTop;
        const bottom = top + marker.offsetHeight;
        const scrollTop = list.scrollTop;
        const clientHeight = list.clientHeight;
        if (top < scrollTop) list.scrollTop = top;
        else if (bottom > scrollTop + clientHeight) list.scrollTop = bottom - clientHeight;
      } else if (popup.current) {
        const y = list.offsetTop + marker.offsetTop + marker.offsetHeight / 2 - list.scrollTop;
        const height = popup.current.offsetHeight;
        const railHeight = rail.clientHeight;
        if (!height) return;
        const top = Math.max(0, Math.min(y - height / 2, railHeight - height));
        // Open beside the first marker immediately. Only animate subsequent moves.
        const style = popup.current.style;
        const baseTop = style.top ? parseFloat(style.top) : top;
        if (!style.top) style.top = `${top}px`;
        style.transform = `translateY(${top - baseTop}px)`;
      }
    };
    position();
    if (previewIndex !== undefined) list.addEventListener('scroll', position);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(rail);
    observer?.observe(list);
    if (popup.current) observer?.observe(popup.current);
    return () => {
      list.removeEventListener('scroll', position);
      observer?.disconnect();
    };
  }, [current, previewIndex, count]);

  const previewOpen = preview !== null && preview.index < count;
  useEffect(() => {
    if (!previewOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [previewOpen]);

  const turn = preview && turns[preview.index + offset];
  const events = preview && activity[preview.index + offset];
  const answer = useMemo(() => turn && events ? answerPreview(turn, events) : '', [turn, events]);

  const jump = useCallback((index: number) => {
    const list = messagesRef.current;
    if (!list) return;
    if (reveal && (index < hidden || list.querySelector('.virtual-turns'))) flushSync(() => reveal(index + offset));
    const target = list.querySelector('.virtual-turns')
      ? list.querySelector<HTMLElement>(`[data-turn-index="${index + offset}"] .message-user`)
      : list.getElementsByClassName('message-user')[index < hidden ? 0 : index - hidden] as HTMLElement | undefined;
    if (!target) return;
    selected.current = index;
    setActive(index);
    setPreview(null);
    onNavigate(target);
  }, [messagesRef, onNavigate, hidden, offset, reveal]);

  if (count < 2) return null;

  return <nav className="turn-navigator" aria-label="Thread turns"
    onMouseLeave={() => setPreview(null)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPreview(null); }}>
    <div className="turn-track" ref={track} onKeyDown={event => {
      const index = Array.from(event.currentTarget.children).indexOf(event.target as Element);
      const next = event.key === 'ArrowDown' ? Math.min(index + 1, count - 1)
        : event.key === 'ArrowUp' ? Math.max(index - 1, 0)
        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
      if (next === null) return;
      event.preventDefault();
      (event.currentTarget.children[next] as HTMLElement).focus();
    }}>
      {turns.slice(offset).map(([user], index) => (
        <TurnMarker key={user.id} user={user} index={index} count={count}
          current={current === index} tabStop={(previewIndex ?? current) === index}
          previewId={previewIndex === index ? previewId : undefined} description={previewIndex === index && answer ? answerId : undefined}
          onPreview={setPreview} onJump={jump} />
      ))}
    </div>
    {turn && preview !== null && <div className="turn-preview" ref={popup} role="tooltip">
      <label className="turn-preview-body" htmlFor={previewId}>
        <span className="turn-preview-count">Turn {preview.index + 1} of {count}</span>
        <strong dir="auto">{preview.prompt}</strong>
        {answer && <span id={answerId} dir="auto" className="turn-preview-answer">{answer}</span>}
      </label>
    </div>}
  </nav>;
});

const TurnMarker = memo(function TurnMarker({ user, index, count, current, tabStop, previewId, description, onPreview, onJump }: {
  user: Message; index: number; count: number; current: boolean; tabStop: boolean; previewId?: string; description?: string;
  onPreview: (preview: Preview) => void; onJump: (index: number) => void;
}) {
  const prompt = useMemo(() => excerpt(promptPreviewText(user.content), 100) || 'Code snippet', [user.content]);
  const show = () => onPreview({ index, prompt });
  return <button type="button" className="turn-marker" id={previewId} tabIndex={tabStop ? 0 : -1}
    aria-label={`Turn ${index + 1} of ${count}, ${prompt}`} aria-current={current ? 'location' : undefined}
    aria-describedby={description}
    data-preview={previewId ? true : undefined}
    onMouseEnter={show} onFocus={show}
    onClick={() => onJump(index)} />;
});
