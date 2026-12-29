import { useEffect, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import { THREAD_AGENT_CHANGED_EVENT } from '../lib/threadAgentEvents';
import type { ThreadAgents } from '../lib/types';

const NONE: ThreadAgents = { host: null, agents: {} };

/**
 * The agent each thread was last given. `revision` changes when a thread is
 * created or starts a turn, which are the moments its agent is saved.
 */
export function useThreadAgents(revision: string): ThreadAgents {
  const [state, setState] = useState(NONE);
  useEffect(() => {
    if (!nativeAvailable || !api.threadAgents) return;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      // Labels only. Keep the last known ones if a read fails.
      const next = await api.threadAgents().catch(() => null);
      if (next && current === request) setState(next);
    };
    void refresh();
    window.addEventListener(THREAD_AGENT_CHANGED_EVENT, refresh);
    return () => {
      request = -1;
      window.removeEventListener(THREAD_AGENT_CHANGED_EVENT, refresh);
    };
  }, [revision]);
  return state;
}
