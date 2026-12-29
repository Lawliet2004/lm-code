import { useEffect, useRef, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import type { ToolApproval } from '../lib/types';

export interface SubagentApproval { conversationId: string; request: ToolApproval }

/** Requests from background subagents, which outlive the response that started them. */
export function useSubagentApprovals(onNew: (conversation: string) => void) {
  const [pending, setPending] = useState<SubagentApproval[]>([]);
  const seen = useRef(new Set<string>());
  const notify = useRef(onNew);
  notify.current = onNew;
  useEffect(() => {
    if (!nativeAvailable || !api.pendingSubagentApprovals || !api.onRunsChanged) return;
    let disposed = false;
    let latest = 0;
    const load = async () => {
      const id = ++latest;
      try {
        const list = await api.pendingSubagentApprovals();
        if (disposed || id !== latest || !Array.isArray(list)) return;
        const fresh = list.filter(item => !seen.current.has(item.request.id));
        seen.current = new Set(list.map(item => item.request.id));
        // Keep the array when nothing is waiting, so idle events do not render.
        setPending(old => !old.length && !list.length ? old : list);
        for (const item of fresh) notify.current(item.conversationId);
      } catch { /* The next change reads the list again. */ }
    };
    const stop = api.onRunsChanged(() => void load());
    void load();
    return () => { disposed = true; void stop?.then(off => off()).catch(() => {}); };
  }, []);
  return pending;
}
