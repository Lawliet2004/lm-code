import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { notify } from '../lib/notify';
import { historyTitle } from '../lib/threadTitle';
import type { Conversation } from '../lib/types';
import type { SessionRun } from './useSessionRuns';

/** Tells when a response is ready, failed or needs an answer while nobody looks at it. */
export function useRunNotifications(runs: Record<string, SessionRun>, conversations: Conversation[],
  activeId: RefObject<string | null>, notifiesHere: (id: string) => boolean) {
  const previous = useRef<Record<string, { generating: boolean; approvals: number; scheduled?: boolean }>>({});
  const summary = useMemo(() => Object.entries(runs)
    .map(([id, run]) => `${id}:${run.generating ? 1 : 0}:${run.approvals.length}`).join('|'), [runs]);
  const titles = useRef(conversations);
  titles.current = conversations;
  useEffect(() => {
    const next: typeof previous.current = {};
    for (const [id, run] of Object.entries(runs)) {
      const before = previous.current[id];
      const approvals = run.approvals.length;
      if (before && notifiesHere(id)) {
        const body = historyTitle(titles.current.find(item => item.id === id)?.title ?? '') || 'LM Code';
        const about = { body, thread: id, shown: id === activeId.current };
        if (approvals > before.approvals) notify('needed', { ...about, title: 'A thread needs you' });
        else if (before.generating && !run.generating && !before.scheduled) {
          const answer = [...run.messages].reverse().find(message => message.role === 'assistant');
          if (run.error) notify('failed', { ...about, title: 'A response failed', text: run.error });
          // Stopping it was the person's own decision.
          else if (answer?.status !== 'interrupted') notify('done', { ...about, title: 'A response is ready', text: answer?.content });
        }
      }
      next[id] = { generating: run.generating, approvals, scheduled: run.scheduled };
    }
    previous.current = next;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary]);
}
