export const THREAD_AGENT_CHANGED_EVENT = 'lmcode:thread-agent-changed';

/** Tell the thread list that a conversation was moved to another agent. */
export function notifyThreadAgentChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(THREAD_AGENT_CHANGED_EVENT));
  }
}
