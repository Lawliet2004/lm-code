import { useEffect, useState } from 'react';
import { ActivityLabel, ThinkingIndicator } from './ActivityIndicator';
import { TraceIcon } from './TraceIcon';
import { useElapsed } from '../hooks/useElapsed';

/** Answer text needs no caption unless it has stopped arriving for this long. */
const STALLED = 4000;
/** A phase that is over sooner than this is not worth naming. */
const SLOW = 2000;

/** The line under the newest step. It speaks only when no row on screen does.
 * Its height stays reserved for the whole run, so it never moves the thread. */
export function LiveStatus({ label, phase, waiting = false, covered, answer = 0, started = false }: {
  label?: string;
  /** A routine phase, named only once it takes a while. */
  phase?: string;
  /** The run is waiting for a person, so nothing here should look busy. */
  waiting?: boolean;
  /** What already says the run is busy: a step, or a thought standing in this line's place. */
  covered?: 'steps' | 'row';
  /** Length of the answer text on screen. */
  answer?: number;
  /** Whether the run has used a tool yet. */
  started?: boolean;
}) {
  const [stalledAt, setStalledAt] = useState(-1);
  useEffect(() => {
    if (!answer || covered) return;
    const timer = setTimeout(() => setStalledAt(answer), STALLED);
    return () => clearTimeout(timer);
  }, [answer, covered]);
  const [slow, setSlow] = useState('');
  useEffect(() => {
    if (!phase) return;
    const timer = setTimeout(() => setSlow(phase), SLOW);
    return () => clearTimeout(timer);
  }, [phase]);
  const shown = !covered && (!answer || stalledAt === answer);
  const elapsed = useElapsed(shown && !waiting);
  const text = label ?? (phase && slow === phase ? phase : undefined) ?? (started || answer ? 'Working' : 'Thinking');
  return <div className="activity-live" data-covered={covered}>
    {shown && <div className="activity-row" role="status">
      {waiting ? <TraceIcon kind="question" size={16} /> : <ThinkingIndicator />}
      <span className="activity-text"><ActivityLabel active={!waiting}>{text}</ActivityLabel></span>
      {elapsed && <span className="activity-end"><span className="activity-meta" aria-hidden="true">{elapsed}</span></span>}
    </div>}
  </div>;
}
