import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';

const NONE: ReadonlySet<string> = new Set();

/**
 * Threads picked in the sidebar. Ctrl- or ⌘-click picks one, Shift-click picks
 * everything up to it, and once something is picked a plain click does too.
 */
export function useThreadSelection(known: ReadonlySet<string>, rows: () => string[], start: string | null) {
  const [chosen, setChosen] = useState(NONE);
  const anchor = useRef<string | null>(null);
  // A thread deleted elsewhere must not stay picked.
  const picked = useMemo(() => {
    const present = [...chosen].filter(id => known.has(id));
    return present.length === chosen.size ? chosen : new Set(present);
  }, [chosen, known]);

  const toggle = useCallback((id: string) => {
    anchor.current = id;
    setChosen(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  }, []);
  const clear = useCallback(() => { anchor.current = null; setChosen(NONE); }, []);
  const all = () => setChosen(new Set(rows()));

  /** Whether the click picked something, so the thread must not open. */
  function click(event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>, id: string): boolean {
    if (event.shiftKey) {
      const order = rows();
      const from = order.indexOf(anchor.current ?? start ?? id), to = order.indexOf(id);
      const range = from < 0 || to < 0 ? [id] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
      anchor.current ??= order[from] ?? id;
      setChosen(current => new Set([...current, ...range]));
      return true;
    }
    if (!event.ctrlKey && !event.metaKey && !picked.size) return false;
    toggle(id);
    return true;
  }
  return { picked, active: picked.size > 0, click, toggle, clear, all };
}
