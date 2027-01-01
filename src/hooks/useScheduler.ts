import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { OLD_TASKS_KEY, oldTasks, type SavedTask, type ScheduledTask, type TaskRun } from '../lib/scheduledTasks';

export interface SchedulerState { tasks: SavedTask[]; runs: TaskRun[] }
type Input = ScheduledTask | (ScheduledTask & { enabled: boolean }) | { step: number } | string;

/** The scheduled tasks. The app's backend keeps them and starts them. */
export function useScheduler(native: boolean) {
  const [state, setState] = useState<SchedulerState>();
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => {
    if (!native) return;
    let current = true;
    const read = async () => {
      const request = ++revision.current;
      try { const next = await api.scheduledTasks('list'); if (current && request === revision.current) setState(next); }
      catch (e) { if (current) setError(errorMessage(e)); }
    };
    const start = async () => {
      const old = oldTasks();
      // Moved once, and only forgotten here after the backend has it.
      if (old.length) try { await api.scheduledTasks('import', undefined, old); localStorage.removeItem(OLD_TASKS_KEY); } catch (e) { if (current) setError(errorMessage(e)); }
      await read();
    };
    const stop = api.onScheduler(() => void read(), text => { if (current) setError(text); });
    void stop.then(start, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; void stop.then(off => off(), () => {}); };
  }, [native]);

  /** Throws when it did not work, and the list stays as it was. */
  const change = useCallback(async (action: string, id: string, input?: Input) => {
    const request = ++revision.current;
    const next = await api.scheduledTasks(action, id, input);
    if (request === revision.current) setState(next);
    setError('');
  }, []);
  return { ready: !!state, tasks: state?.tasks ?? [], runs: state?.runs ?? [], error, setError, change };
}
export type Scheduler = ReturnType<typeof useScheduler>;
