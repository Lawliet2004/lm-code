import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { api, errorMessage } from '../lib/api';
import { forgetPlace, setPlace } from '../lib/newThreadPlace';
import type { ProjectDefaultModel } from '../lib/projectSettings';
import type { Bootstrap, ConversationTools, WorkspaceIndex } from '../lib/types';
import type { useSessionRuns } from './useSessionRuns';

export interface ParallelTask {
  content: string;
  title: string;
  projectId: string;
  /** The branch each worktree starts from. The current one when left out. */
  base?: string;
  setup?: string;
  planMode: boolean;
  tools: ConversationTools;
  /** The agent of the first thread. Its mode also fits other models of the same account. */
  agent?: { harness: string; approvalMode?: string | null };
}
interface Actions {
  sessions: Pick<ReturnType<typeof useSessionRuns>, 'update'>;
  /** Threads whose first message is not with the backend yet. */
  pendingSends: RefObject<Map<string, { cancelled: boolean; backendStarted: boolean; stops: Promise<void>[] }>>;
  /** Threads that the watcher of background runs follows. */
  recoveredRuns: RefObject<ReadonlyMap<string, unknown>>;
  setData: Dispatch<SetStateAction<Bootstrap>>;
  setWorkspaceIndex: (index: WorkspaceIndex) => void;
  /** Puts the message back into the message box of its thread. */
  restore: (id: string, content: string) => void;
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Sends one message to more models. Each gets a thread and a worktree of its
 * own, and works in the background like a scheduled run. A thread that cannot
 * start keeps the message, so it can be sent again from there.
 */
export function useParallelThreads(actions: Actions) {
  const latest = useRef(actions);
  latest.current = actions;

  return useCallback(async (models: readonly ProjectDefaultModel[], task: ParallelTask) => {
    const now = () => latest.current;
    async function run(id: string, native: boolean) {
      const request = { cancelled: false, backendStarted: false, stops: [] as Promise<void>[] };
      now().pendingSends.current.set(id, request);
      now().sessions.update(id, { generating: true, error: '', activity: { state: 'Preparing', activity: task.setup ? 'Creating a worktree and running setup…' : 'Creating a worktree…' } });
      // Until the worktree is there, sending again has to make it.
      setPlace(id, { mode: 'worktree', base: task.base });
      let accepted = false;
      try {
        const made = await api.startThreadWorktree(id, { message: task.content, base: task.base, setup: task.setup });
        now().setWorkspaceIndex(made.workspace);
        forgetPlace(id);
        if (request.cancelled) throw new Error('Stopped before the message was sent.');
        now().sessions.update(id, { notice: made.warning ?? '', activity: { state: 'Preparing', activity: 'Preparing request…' } });
        // From here on the backend owns the run, and its watcher shows it.
        now().pendingSends.current.delete(id);
        accepted = true;
        await api.sendMessage(id, task.content, () => {}, native ? task.tools.sources : [], native ? task.tools.tools : [], task.planMode);
      } catch (error) {
        while (now().recoveredRuns.current.has(id)) await pause(200);
        now().sessions.update(id, { generating: false, activity: null, error: errorMessage(error) });
        if (!accepted) now().restore(id, task.content);
      } finally {
        if (now().pendingSends.current.get(id) === request) now().pendingSends.current.delete(id);
      }
    }

    const problems: string[] = [];
    for (const model of models) {
      const name = model.label || model.modelId || model.instanceId;
      try {
        const native = model.instanceId === 'lmcode';
        const mode = task.agent?.harness === model.instanceId ? task.agent.approvalMode : undefined;
        const thread = await api.createConversation(task.projectId, native ? { harness: 'lmcode' } : { harness: model.instanceId, model: model.modelId ?? null, reasoningEffort: model.effort ?? null, approvalMode: mode });
        const title = `${task.title.slice(0, 110)} · ${name}`;
        const index = await api.saveTaskMeta(thread.id, { projectId: task.projectId, archived: false, pinned: false });
        await api.renameConversation(thread.id, title);
        if (native) {
          await api.saveConversationModel(thread.id, { providerId: model.providerId ?? null, modelId: model.modelId ?? '' });
          await api.saveConversationTools(thread.id, task.tools);
        }
        now().setWorkspaceIndex(index);
        now().setData(current => ({ ...current, conversations: [
          { ...thread, title, ...(native && { providerId: model.providerId ?? null, modelId: model.modelId ?? null, providerSelectionRequired: false }) }, ...current.conversations] }));
        void run(thread.id, native);
      } catch (error) { problems.push(`${name}: ${errorMessage(error)}`); }
    }
    return problems;
  }, []);
}
