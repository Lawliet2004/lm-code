import { useEffect, useState, type ReactNode } from 'react';
import type { Conversation } from '../lib/types';

export function FolderReveal({ expanded, children }: { expanded: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(expanded);
  const [shown, setShown] = useState(expanded);

  useEffect(() => {
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (expanded) {
      setMounted(true);
      // Mount at zero height, then reveal on the next frame so the grid track
      // transitions instead of jumping straight to its final height.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setShown(true));
      });
    } else {
      setShown(false);
      // Fallback ensures unmount even when transitions are disabled (reduced motion / jsdom).
      timer = setTimeout(() => setMounted(false), 450);
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [expanded]);

  if (!mounted) return null;
  return (
    <div
      className={`codex-folder-reveal ${shown ? '' : 'is-collapsed'}`}
      aria-hidden={!expanded}
      inert={!expanded}
      onTransitionEnd={event => {
        if (!expanded && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') {
          setMounted(false);
        }
      }}
    >
      <div className="codex-folder-reveal-inner">{children}</div>
    </div>
  );
}

const LONG_LIST_STEP = 30;

/** Keep large result sets bounded, even when the open thread is near the end. */
export function LongList({ chats, activeId, render }: { chats: Conversation[]; activeId: string | null; render: (chat: Conversation) => ReactNode }) {
  const [limit, setLimit] = useState(LONG_LIST_STEP);
  const shown = chats.slice(0, limit);
  const active = activeId && chats.length > limit ? chats.find(chat => chat.id === activeId) : null;
  if (active && !shown.includes(active)) shown.push(active);
  const remaining = chats.length - shown.length;
  return <>
    {shown.map(render)}
    {remaining > 0 && <button type="button" className="codex-see-all-btn" onClick={() => setLimit(limit + LONG_LIST_STEP)}>Show more ({remaining})</button>}
  </>;
}
