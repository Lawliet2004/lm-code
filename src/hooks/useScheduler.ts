import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { ScheduledTask } from '../lib/scheduledTasks';

export interface SchedulerState {
  jobs: Record<string, { name: string; steps?: string[]; next: number | null; endpoint: string | null }>;
  runs: {
    id: string;
    taskId: string;
    step?: number;
    status: string;
    at: number;
    error?: string;
    conversationId?: string;
  }[];
}

export function useScheduler(native: boolean) {
  const desktop = native && typeof api.scheduledTasks === 'function';
  const [state, setState] = useState<SchedulerState>({ jobs: {}, runs: [] });
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const refresh = async () => {
      const request = ++revision.current;
      try {
        const next = await api.scheduledTasks('list');
        if (!disposed && request === revision.current) {
          setState(next);
          setReady(true);
        }
      } catch (e) {
        if (!disposed) setError(String(e));
      }
    };
    const stop = api.onScheduler(refresh, setError);
    void stop.then(refresh).catch((e) => {
      if (!disposed) setError(String(e));
    });
    return () => {
      disposed = true;
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [desktop]);

  async function change(action: string, id: string, task?: ScheduledTask | { step: number }) {
    setError('');
    const request = ++revision.current;
    try {
      const result = await api.scheduledTasks(action, id, task);
      if (request === revision.current) setState(result);
    } catch (e) {
      setError(String(e));
    }
  }

  return { desktop, ready, ...state, error, change };
}
