import type { ChatEvent, Message } from './types';
import { toolOperationId } from './toolActivity';
import { toolOutput } from './toolOutput';

/** How much answer text stood before each live call, by row or draft ID. Text and
 * calls share one ordered channel, but the journal records the text later. */
export const textBefore = new Map<string, number>();
const MAX_CUTS = 400;
function rememberCut(id: string, rows: Message[], messageId: string) {
  if (textBefore.has(id)) return;
  textBefore.set(id, rows.find(row => row.id === messageId)?.content.length ?? 0);
  if (textBefore.size > MAX_CUTS) textBefore.delete(textBefore.keys().next().value!);
}

/** What a draft already said about its call. The live row starts with it, since
 * the event that starts a shell command does not repeat the command. */
type DraftRequest = { name?: string; arguments?: Record<string, unknown> };

// One buffer per send, including background conversations. The caller flushes
// before presentation changes and on settlement, even after cancellation.
export function createMessageStream(
  conversationId: string,
  setMessages: (change: (rows: Message[]) => Message[]) => void,
  streamedTools: Set<string>,
) {
  // Leading-edge + trailing-edge rAF throttle: flush the first chunk
  // immediately (0 ms TTFT), and coalesce dense bursts to <= 1 commit/frame.
  const pendingDeltas = new Map<string, { content: string; reasoning: string; before?: readonly string[] }>();
  const draftIds = new Map<string, string>();
  const requests = new Map<string, DraftRequest>();
  /** Calls the current round is still writing. */
  let drafting: { stepId?: string | null; ids: string[] } = { ids: [] };
  let deltaFrame: number | null = null;
  let lastDeltaFlush = 0;
  const flushPendingDeltas = () => {
    if (deltaFrame !== null) {
      cancelAnimationFrame(deltaFrame);
      deltaFrame = null;
    }
    if (pendingDeltas.size === 0) return;
    lastDeltaFlush = performance.now();
    const batch = Array.from(pendingDeltas.entries());
    pendingDeltas.clear();
    setMessages(current => {
      let next = current;
      let changed = false;
      for (const [messageId, delta] of batch) {
        let idx = -1;
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].id === messageId) { idx = i; break; }
        }
        if (idx >= 0) {
          if (!changed) { next = next.slice(); changed = true; }
          const message = next[idx];
          next[idx] = { ...message, content: message.content + delta.content, reasoning: message.reasoning + delta.reasoning };
          for (const id of delta.before ?? []) textBefore.set(id, next[idx].content.length);
        } else if (delta.content || delta.reasoning) {
          if (!changed) { next = next.slice(); changed = true; }
          next.push({ id: messageId, conversationId, role: 'assistant', content: delta.content, reasoning: delta.reasoning, status: 'streaming', createdAt: Date.now() });
          for (const id of delta.before ?? []) textBefore.set(id, delta.content.length);
        }
      }
      return next;
    });
  };

  function acceptDraft(event: ChatEvent) {
    const payload = event.item!.payload as { itemId?: string; payload?: Record<string, unknown>; item?: { id?: string; kind?: string; payload?: Record<string, unknown> } } | null;
    const id = payload?.item?.id ?? payload?.itemId;
    if (!id || payload?.item && payload.item.kind !== 'tool') return;
    if (payload?.item) {
      flushPendingDeltas();
      setMessages(current => { rememberCut(id, current, event.messageId); return current; });
      if (drafting.stepId !== event.stepId) drafting = { stepId: event.stepId, ids: [] };
      drafting.ids = [...drafting.ids, id];
    }
    const draft = payload?.item?.payload ?? payload?.payload;
    if (typeof draft?.callId === 'string') draftIds.set(id, draft.callId);
    const callId = draftIds.get(id);
    if (callId && draft) requests.set(callId, { ...requests.get(callId), ...(draft as DraftRequest) });
  }

  function accept(event: ChatEvent) {
    if (event.item) { acceptDraft(event); return; }
    if (event.toolStream) {
      const stream = event.toolStream;
      // A draft without a call ID is shown under its own.
      const toolMsgId = stream.type === 'written' && !stream.toolCallId ? stream.itemId : toolOperationId(stream.toolCallId, event.runId, event.stepId);
      streamedTools.add(toolMsgId);
      if (stream.type === 'written') {
        toolOutput.append(conversationId, toolMsgId, 'written', stream.chunk);
        return;
      }
      if (stream.type === 'started') {
        flushPendingDeltas();
        const asked = requests.get(stream.toolCallId);
        setMessages(current => {
          if (current.some(m => m.id === toolMsgId)) return current;
          rememberCut(toolMsgId, current, event.messageId);
          return [
            ...current,
            {
              id: toolMsgId,
              conversationId,
              role: 'tool',
              content: JSON.stringify({
                request: {
                  callId: stream.toolCallId,
                  runId: event.runId,
                  stepId: event.stepId,
                  name: stream.toolName,
                  arguments: {
                    ...asked?.arguments,
                    ...Object.fromEntries(Object.entries(stream.arguments ?? {}).filter(([, value]) => value != null)),
                    ...(stream.command != null && { command: stream.command }),
                    ...(stream.language != null && { language: stream.language }),
                    ...(stream.cwd != null && { cwd: stream.cwd }),
                  },
                  decision: 'allowed',
                },
                result: {
                  stdout: '',
                  stderr: '',
                  exitCode: null,
                },
              }),
              reasoning: '',
              status: 'streaming',
              createdAt: Date.now(),
            },
          ];
        });
        return;
      }
      if (stream.type === 'outputChunk') {
        toolOutput.append(conversationId, toolMsgId, stream.stream === 'stderr' ? 'stderr' : 'stdout', stream.chunk ?? '');
        return;
      }
      if (stream.type === 'finished') {
        flushPendingDeltas();
        const output = toolOutput.read(conversationId, toolMsgId);
        setMessages(current =>
          current.map(m => {
            if (m.id !== toolMsgId) return m;
            let record: Record<string, unknown> = {};
            try { record = JSON.parse(m.content); } catch { /* ignore */ }
            const res = (record.result && typeof record.result === 'object' && !Array.isArray(record.result))
              ? { ...(record.result as Record<string, unknown>) }
              : {};
            res.stdout = output.stdout;
            res.stderr = output.stderr;
            res.exitCode = stream.exitCode;
            res.durationMs = stream.durationMs;
            if (stream.error) res.error = stream.error;
            record.result = res;
            const isErr = (stream.exitCode !== null && stream.exitCode !== undefined && stream.exitCode !== 0) || Boolean(stream.error);
            return { ...m, content: JSON.stringify(record), status: isErr ? 'error' : 'complete' };
          })
        );
        return;
      }
    }
    if (!event.messageId || (!event.replaceDraft && !event.content && !event.reasoning)) return;
    if (event.replaceDraft) {
      pendingDeltas.delete(event.messageId);
      flushPendingDeltas();
      lastDeltaFlush = 0;
      setMessages(current => {
        const existing = current.find(message => message.id === event.messageId);
        if (existing) return current.map(message => message.id === event.messageId ? {
          ...message,
          content: event.content,
          reasoning: event.reasoning,
        } : message);
        if (!event.content && !event.reasoning) return current;
        return [...current, { id: event.messageId, conversationId, role: 'assistant', content: event.content, reasoning: event.reasoning, status: 'streaming', createdAt: Date.now() }];
      });
      return;
    }
    // Text is sent in batches, calls at once, so a call can overtake the end of
    // the sentence before it. All text of a round comes before its calls.
    const before = event.content && drafting.ids.length && drafting.stepId === event.stepId ? drafting.ids : undefined;
    const entry = pendingDeltas.get(event.messageId);
    if (entry) {
      entry.content += event.content;
      entry.reasoning += event.reasoning;
      entry.before = before ?? entry.before;
    } else {
      pendingDeltas.set(event.messageId, { content: event.content, reasoning: event.reasoning, before });
    }
    if (lastDeltaFlush === 0) {
      flushPendingDeltas();
    } else if (deltaFrame === null) {
      deltaFrame = requestAnimationFrame(flushPendingDeltas);
    }
  }
  return { accept, flushPendingDeltas };
}
