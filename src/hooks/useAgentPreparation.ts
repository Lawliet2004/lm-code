import { useCallback, useEffect, useRef } from 'react';
import { api, nativeAvailable } from '../lib/api';

/** How often typing says that a message is still coming. The agent waits longer. */
const REPEAT = 45_000;

type Agent = Parameters<typeof api.prepareAgent>[2];

/** Agents can take seconds to start. This starts the one a message is about to
 * go to while it is still being typed, so that sending it only has to send it.
 * Nothing that was typed is involved. Returns what to call for every keystroke. */
export function useAgentPreparation({ enabled, generating, conversationId, projectId, skip, agent }: {
  enabled: boolean;
  generating: boolean;
  conversationId: string | null;
  /** The project of a thread that does not exist yet. */
  projectId?: string | null;
  /** The agent will not work in the project's folder. */
  skip?: () => boolean;
  agent: () => Agent;
}): () => void {
  const latest = useRef({ enabled, generating, conversationId, projectId, skip, agent });
  latest.current = { enabled, generating, conversationId, projectId, skip, agent };
  const asked = useRef({ key: '', at: 0 });
  // A turn uses up the agent that waited for it.
  useEffect(() => { if (generating) asked.current = { key: '', at: 0 }; }, [generating]);
  return useCallback(() => {
    const now = latest.current;
    if (!now.enabled || now.generating || !nativeAvailable || !api.prepareAgent || now.skip?.()) return;
    const agent = now.agent(), project = now.conversationId ? null : now.projectId ?? null;
    const key = JSON.stringify([now.conversationId, project, agent]);
    if (asked.current.key === key && Date.now() - asked.current.at < REPEAT) return;
    asked.current = { key, at: Date.now() };
    // Sending starts the agent anyway, and reports what is wrong with it.
    void api.prepareAgent(now.conversationId, project, agent).catch(() => {});
  }, []);
}
