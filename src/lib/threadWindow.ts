import { useEffect, useRef, useState } from 'react';
import { api, nativeAvailable } from './api';

/** The only thread this window shows, or null in the main window. */
export const windowThread = typeof window === 'undefined' ? null
  : new URLSearchParams(window.location.search).get('thread');

/** Threads open in a window of their own. Only the main window needs them. */
export function useThreadWindows(onClosed: (id: string) => void) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const current = useRef(ids);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (!nativeAvailable || windowThread || !api.threadWindows || !api.onThreadWindows) return;
    let disposed = false;
    let changed = false;
    const apply = (list: string[]) => {
      if (disposed || !Array.isArray(list)) return;
      const next = new Set(list);
      const gone = [...current.current].filter(id => !next.has(id));
      current.current = next;
      setIds(next);
      for (const id of gone) closed.current(id);
    };
    const stop = api.onThreadWindows(list => { changed = true; apply(list); });
    // An event that arrives first is newer than this answer.
    void stop.then(() => api.threadWindows()).then(list => { if (!changed) apply(list); }).catch(() => {});
    return () => { disposed = true; void stop.then(off => off()).catch(() => {}); };
  }, []);
  return { ids, current };
}
