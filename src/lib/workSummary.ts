import type { RunRecord, SessionEvent, TaskOutcome } from './types';

const STATUS_VERBS: Record<string, string> = {
  running: 'Working',
  paused: 'Paused',
  failed: 'Failed',
  cancelled: 'Stopped',
  stopped: 'Stopped',
  outcome_unknown: 'Outcome unknown',
};

export function formatWorkDuration(elapsedMs: number | null): string | null {
  if (elapsedMs === null || !Number.isFinite(elapsedMs)) return null;
  const seconds = Math.max(0, Math.round(elapsedMs / 1000));
  if (seconds >= 60) {
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
  }
  return `${seconds}s`;
}

export function computeWorkMeta(
  toolsCount: number,
  events: readonly SessionEvent[] = [],
  run?: RunRecord | null,
) {
  const end = [...events].reverse().find(event => event.eventType === 'turn_end');
  const start = events.find(event => event.eventType === 'turn_start' && event.runId === end?.runId);
  // Paused runs are not timed: their updatedAt - createdAt span includes idle time.
  const elapsed = run
    ? ['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(run.status)
      ? run.updatedAt - run.createdAt
      : null
    : start && end
      ? end.createdAt - start.createdAt
      : null;
  const duration = formatWorkDuration(elapsed);
  const outcome = end?.payload as TaskOutcome | undefined;
  const status = run?.status ?? outcome?.status;
  const verb = status && !['completed', 'complete'].includes(status) ? STATUS_VERBS[status] ?? 'Stopped' : 'Worked';
  const label = duration
    ? `${verb} for ${duration}`
    : status && !['completed', 'complete'].includes(status)
      ? verb
      : 'Work details';
  const toggleLabel = duration
    ? `${verb} for ${duration}`
    : status && !['completed', 'complete'].includes(status)
      ? verb
      : toolsCount > 0
        ? `Worked · ${toolsCount} ${toolsCount === 1 ? 'step' : 'steps'}`
        : 'Work details';
  return { end, start, elapsed, duration, outcome, status, verb, label, toggleLabel };
}
