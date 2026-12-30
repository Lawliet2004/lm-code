import { useEffect, useRef, useState } from 'react';

/** The card beside a sidebar row. It waits for a resting pointer and stays
 * away while the list is scrolling. */
export function useRowPreview() {
  const [hoverPreview, setHoverPreview] = useState<{ id: string; left: number; top: number; folder?: boolean } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);

  function hideConversationPreview() {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPreview(null);
  }

  const lastListScroll = useRef(-Infinity);
  function onListScroll() {
    lastListScroll.current = performance.now();
    hideConversationPreview();
  }

  function scheduleConversationPreview(id: string, row: HTMLButtonElement, folder = false) {
    if (window.matchMedia?.('(hover: none)').matches) return;
    // A stationary pointer crosses rows during wheel and touchpad scrolling.
    if (performance.now() - lastListScroll.current < 160 && !row.matches(':focus-visible')) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    setHoverPreview(null);
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      if (!row.isConnected) return;
      const rect = (folder ? row.parentElement ?? row : row).getBoundingClientRect();
      const width = Math.min(300, window.innerWidth - 24);
      const right = rect.right + 6;
      const left = right + width <= window.innerWidth - 12
        ? right
        : Math.max(12, rect.left - width - 6);
      const top = Math.max(12, Math.min(rect.top, window.innerHeight - 148));
      setHoverPreview({ id, left, top, folder });
    }, 400);
  }

  return { hoverPreview, hideConversationPreview, scheduleConversationPreview, onListScroll };
}
