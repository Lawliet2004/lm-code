import type { ChatEvent, Message } from './types';
import { toolOperationId } from './toolActivity';
import { toolOutput } from './toolOutput';

// One buffer per send, including background conversations. The caller flushes
// before presentation changes and on settlement, even after cancellation.
export function createMessageStream(
  conversationId: string,
  setMessages: (change: (rows: Message[]) => Message[]) => void,
  streamedTools: Set<string>,
) {
  // Leading-edge + trailing-edge rAF throttle: flush the first chunk
  // immediately (0 ms TTFT), and coalesce dense bursts to <= 1 commit/frame.
  const pendingDeltas = new Map<string, { content: string; reasoning: string }>();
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
        } else if (delta.content || delta.reasoning) {
          if (!changed) { next = next.slice(); changed = true; }
          next.push({ id: messageId, conversationId, role: 'assistant', content: delta.content, reasoning: delta.reasoning, status: 'streaming', createdAt: Date.now() });
        }
      }
      return next;
    });
  };

  function accept(event: ChatEvent) {
    if (event.toolStream) {
      const stream = event.toolStream;
      const toolMsgId = toolOperationId(stream.toolCallId, event.runId, event.stepId);
      streamedTools.add(toolMsgId);
      if (stream.type === 'started') {
        flushPendingDeltas();
        setMessages(current => {
          if (current.some(m => m.id === toolMsgId)) return current;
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
                    ...stream.arguments,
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
    const entry = pendingDeltas.get(event.messageId);
    if (entry) {
      entry.content += event.content;
      entry.reasoning += event.reasoning;
    } else {
      pendingDeltas.set(event.messageId, { content: event.content, reasoning: event.reasoning });
    }
    if (lastDeltaFlush === 0) {
      flushPendingDeltas();
    } else if (deltaFrame === null) {
      deltaFrame = requestAnimationFrame(flushPendingDeltas);
    }
  }
  return { accept, flushPendingDeltas };
}
