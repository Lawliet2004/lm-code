import type { SessionRun } from '../hooks/useSessionRuns';

/**
 * What waits to be sent in a thread. A failed response holds the queue as a
 * pause does. `elsewhere` means another window owns the thread: its messages
 * are known here, but not whether it paused them.
 */
export function queueStatus(run: Pick<SessionRun, 'followUps' | 'queuePaused' | 'error'> | undefined, elsewhere = false) {
  const count = run?.followUps.length ?? 0;
  if (!run || !count) return null;
  const paused = !elsewhere && (run.queuePaused || Boolean(run.error));
  return { count, paused, label: `${count} queued ${count === 1 ? 'message' : 'messages'}${paused ? ', paused' : ''}` };
}
