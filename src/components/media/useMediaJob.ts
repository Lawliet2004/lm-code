import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';

export interface MediaJob { label: string; done: number }

/** One job at a time for a viewer: progress, stopping it, and its error. */
export function useMediaJob() {
  const [job, setJob] = useState<MediaJob>();
  const [error, setError] = useState('');
  const current = useRef('');

  const stop = useCallback(() => {
    if (current.current) void api.mediaCancel(current.current).catch(() => {});
    current.current = '';
    setJob(undefined);
  }, []);
  useEffect(() => stop, [stop]);

  /** Resolves with nothing when the job was stopped or failed. */
  const run = useCallback(async <T,>(label: string, work: (id: string) => Promise<T>): Promise<T | undefined> => {
    stop();
    const id = crypto.randomUUID();
    current.current = id;
    setError('');
    setJob({ label, done: 0 });
    const off = await api.onMediaProgress(id, done => { if (current.current === id) setJob({ label, done }); }).catch(() => () => {});
    try {
      const result = await work(id);
      return current.current === id ? result : undefined;
    } catch (cause) {
      if (current.current === id) setError(errorMessage(cause));
      return undefined;
    } finally {
      off();
      if (current.current === id) { current.current = ''; setJob(undefined); }
    }
  }, [stop]);

  return { job, error, setError, run, stop };
}
