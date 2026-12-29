import type { RunRecord, SessionEvent, TaskOutcome } from './types';

const STATUS_VERBS: Record<string, string> = {
  running: 'Working',
  paused: 'Worked',
  failed: 'Failed',
  cancelled: 'Stopped',
  stopped: 'Stopped',
  outcome_unknown: 'Worked',
  interrupted: 'Stopped',
  error: 'Failed',
};

export function formatWorkDuration(elapsedMs: number | null): string | null {
  if (elapsedMs === null || !Number.isFinite(elapsedMs)) return null;
  const seconds = Math.max(0, Math.round(elapsedMs / 1000));
  if (seconds >= 3600) {
    const minutes = Math.round(seconds / 60);
    return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
  }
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
  const ends = events.filter(event => event.eventType === 'turn_end');
  const end = ends[ends.length - 1];
  const starts = new Map(events.filter(event => event.eventType === 'turn_start').map(event => [event.runId, event]));
  const start = starts.get(end?.runId);
  // A recovered turn has several runs. Add up their work, not the gaps between.
  const spans = ends.flatMap(event => {
    const began = starts.get(event.runId);
    return began && event.createdAt >= began.createdAt ? [event.createdAt - began.createdAt] : [];
  });
  const journaled = spans.length ? spans.reduce((sum, span) => sum + span, 0) : null;
  // A paused run's updatedAt can include idle time, so only its journal is timed.
  const elapsed = run && spans.length < 2 && ['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(run.status)
    ? run.updatedAt - run.createdAt
    : journaled;
  const duration = formatWorkDuration(elapsed);
  const outcome = end?.payload as TaskOutcome | undefined;
  const status = run?.status ?? outcome?.status;
  const verb = status && !['completed', 'complete'].includes(status) ? STATUS_VERBS[status] ?? 'Stopped' : 'Worked';
  const timed = `${verb} ${verb === 'Stopped' || verb === 'Failed' ? 'after' : 'for'} ${duration}`;
  const label = duration
    ? timed
    : status && !['completed', 'complete'].includes(status)
      ? verb
      : 'Work details';
  const toggleLabel = duration
    ? timed
    : status && !['completed', 'complete'].includes(status)
      ? verb
      : toolsCount > 0
        ? `Worked · ${toolsCount} ${toolsCount === 1 ? 'step' : 'steps'}`
        : 'Work details';
  return { end, start, elapsed, duration, outcome, status, verb, label, toggleLabel };
}
