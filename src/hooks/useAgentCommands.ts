import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { AgentCommand } from '../lib/types';

/** How long a list is shown without asking the agent again. */
const FRESH = 60_000;
/** How long a failure is shown before typing asks again. */
const RETRY = 10_000;

const NONE: AgentCommand[] = [];

type Agent = Parameters<typeof api.listAgentCommands>[2];

export interface AgentCommands {
  items: AgentCommand[];
  loading: boolean;
  error: string;
  /** Ask the agent, unless its list is fresh or already on the way. */
  load: () => void;
}

/** The commands and skills of the agent a message would go to. The agent is only
 * asked once a menu opens, because asking starts it. An older list stays visible
 * while a new one is fetched. */
export function useAgentCommands({ enabled, conversationId, projectId, agent }: {
  enabled: boolean;
  conversationId: string | null;
  /** The project of a thread that does not exist yet. */
  projectId?: string | null;
  agent: Agent;
}): AgentCommands {
  const project = conversationId ? null : projectId ?? null;
  // A list depends on the account and the folder, not on the model.
  const key = JSON.stringify([agent.harness, conversationId, project]);
  const lists = useRef(new Map<string, { items: AgentCommand[]; at: number }>());
  const asking = useRef(new Set<string>());
  const failed = useRef(new Map<string, number>());
  const [state, setState] = useState<{ key: string; loading: boolean; error: string; items: AgentCommand[] }>({ key: '', loading: false, error: '', items: NONE });
  const latest = useRef({ enabled, conversationId, project, agent, key });
  latest.current = { enabled, conversationId, project, agent, key };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(() => {
    const now = latest.current;
    if (!now.enabled || !nativeAvailable || typeof api.listAgentCommands !== 'function') return;
    const known = lists.current.get(now.key);
    const show = (next: { loading: boolean; error: string; items: AgentCommand[] }) => {
      if (!mounted.current) return;
      const visible = latest.current.key === now.key;
      // The user may be on another agent by now. This one's list still counts when they return.
      setState(old => !visible && old.key !== now.key ? old
        : old.key === now.key && old.loading === next.loading && old.error === next.error && old.items === next.items ? old : { key: now.key, ...next });
    };
    if (known && Date.now() - known.at < FRESH) {
      show({ loading: false, error: '', items: known.items });
      return;
    }
    if (Date.now() - (failed.current.get(now.key) ?? -RETRY) < RETRY) return;
    show({ loading: true, error: '', items: known?.items ?? NONE });
    if (asking.current.has(now.key)) return;
    asking.current.add(now.key);
    void api.listAgentCommands(now.conversationId, now.project, now.agent).then(found => {
      const items = Array.isArray(found) ? found : [];
      lists.current.set(now.key, { items, at: Date.now() });
      show({ loading: false, error: '', items });
    }).catch(error => {
      failed.current.set(now.key, Date.now());
      show({ loading: false, error: errorMessage(error), items: known?.items ?? NONE });
    })
      .finally(() => asking.current.delete(now.key));
  }, []);

  const current = state.key === key;
  const items = current ? state.items : lists.current.get(key)?.items;
  return useMemo(() => ({
    items: items ?? NONE, loading: current && state.loading, error: current ? state.error : '', load,
  }), [items, current, state.loading, state.error, load]);
}
