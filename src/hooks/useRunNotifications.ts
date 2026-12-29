import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Conversation } from '../lib/types';
import type { SessionRun } from './useSessionRuns';

function notifyUser(titleText: string, bodyText: string) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(titleText, { body: bodyText });
    }
  } catch { /* Notification API unavailable in this environment. */ }
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx && !document.hidden) return;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.04, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => { void ctx.close().catch(() => {}); };
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
    }
  } catch { /* Web Audio unavailable or blocked. */ }
}

/** Notify when a background run finishes or requests approval while unfocused. */
export function useRunNotifications(runs: Record<string, SessionRun>, conversations: Conversation[],
  activeId: RefObject<string | null>, notifiesHere: (id: string) => boolean) {
  const previous = useRef<Record<string, { generating: boolean; approvals: number }>>({});
  const summary = useMemo(() => Object.entries(runs)
    .map(([id, run]) => `${id}:${run.generating ? 1 : 0}:${run.approvals.length}`).join('|'), [runs]);
  const titles = useRef(conversations);
  titles.current = conversations;
  useEffect(() => {
    const next: typeof previous.current = {};
    for (const [id, run] of Object.entries(runs)) {
      const prior = previous.current[id];
      const approvals = run.approvals.length;
      const finished = prior ? prior.generating && !run.generating && !run.error : false;
      const needsApproval = prior ? approvals > prior.approvals : false;
      if ((finished || needsApproval) && notifiesHere(id) && (document.hidden || id !== activeId.current)) {
        notifyUser(finished ? 'Response ready' : 'Approval needed', titles.current.find(c => c.id === id)?.title ?? 'LM Code');
      }
      next[id] = { generating: run.generating, approvals };
    }
    previous.current = next;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary]);
}
