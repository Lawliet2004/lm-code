import { useEffect, useState } from 'react';
import { formatWorkDuration } from '../lib/workSummary';

/** Whole seconds since something started, once a second has passed. */
export function useElapsed(active: boolean, since?: number): string | undefined {
  const [now, setNow] = useState(0);
  const [mounted, setMounted] = useState(0);
  useEffect(() => {
    if (!active) return;
    setMounted(Date.now());
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, since]);
  const elapsed = now - (since ?? mounted);
  return active && now && elapsed >= 1000 ? formatWorkDuration(Math.floor(elapsed / 1000) * 1000) ?? undefined : undefined;
}
