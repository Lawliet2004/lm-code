import { toolRecord, toolOperationId } from './toolActivity';
import { unwrappedCall } from './toolWords';
import type { Message, SessionEvent } from './types';
import { isPlanStateTool } from './planSteps';
import { reduceTurnItems, type TurnItem } from './turnItems';

function toolCalls(events: SessionEvent[]) {
  const seen = new Set<string>();
  return [...events].sort((a, b) => a.seq - b.seq).filter(event => {
    if (event.eventType !== 'tool_call') return false;
    const call = event.payload as { name?: string; arguments?: Record<string, unknown> };
    if (isPlanStateTool(String(call.name ?? ''), call.arguments)) return false;
    const key = JSON.stringify([event.runId, event.stepId, event.toolCallId ?? event.id]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

const replay = new WeakMap<SessionEvent, { result?: SessionEvent; processId?: string; ended: boolean; awaiting: boolean; interruptedApproval: boolean; message: Message }>();

/** Run identity and call intervals prevent reused provider IDs crossing runs.
 * Immutable event objects also let completed replay rows retain their identity. */
export function activityTools(events: SessionEvent[], messages: Message[], items = reduceTurnItems(events), active = true): Message[] {
  const calls = toolCalls(events);
  if (!calls.length) return messages.filter(message => message.role === 'tool' && !isPlanMessage(message));
  const resultEvents = events.filter(event => event.eventType === 'tool_result').sort((a, b) => a.seq - b.seq);
  const results = new Map(resultEvents.map(event => [JSON.stringify([event.runId, event.stepId ?? null, event.toolCallId]), event]));
  const processes = new Map(events.filter(event => event.eventType === 'process_started' && event.toolCallId)
    .map(event => [JSON.stringify([event.runId, event.stepId ?? null, event.toolCallId]), (event.payload as { processId?: string })?.processId]));
  const pending = new Set(items.filter(item => item.kind === 'approval' && item.status === 'awaiting' && typeof item.payload.callId === 'string')
    .map(item => JSON.stringify([item.runId, item.payload.stepId ?? null, item.payload.callId])));
  const interruptedApprovals = new Set(items.filter(item => item.kind === 'approval' && item.status === 'interrupted' && typeof item.payload.callId === 'string')
    .map(item => JSON.stringify([item.runId, item.payload.stepId ?? null, item.payload.callId])));
  const ended = new Set(events.filter(event => event.eventType === 'turn_end').map(event => event.runId));
  const byMessageId = new Map<string, Message>();
  const candidates = new Map<string, Message[]>();
  const legacy = new Map<string, Message[]>();
  for (const message of messages) if (message.role === 'tool') {
    byMessageId.set(message.id, message);
    const request = toolRecord(message).request;
    for (const key of new Set([message.id, typeof request?.callId === 'string' ? `tool-${request.callId}` : message.id])) {
      const list = candidates.get(key) ?? []; list.push(message); candidates.set(key, list);
    }
    if (request && !request.callId) {
      const key = JSON.stringify([request.name, request.arguments ?? {}]);
      const list = legacy.get(key) ?? []; list.push(message); legacy.set(key, list);
    }
  }
  const lastCallById = new Map<string | null | undefined, SessionEvent>();
  const nextCalls = new Map<SessionEvent, SessionEvent>();
  const reused = new Set<string | null | undefined>();
  for (const call of calls) {
    const previous = lastCallById.get(call.toolCallId);
    if (previous) { nextCalls.set(previous, call); reused.add(call.toolCallId); }
    lastCallById.set(call.toolCallId, call);
  }
  const matched = new Set<Message>();
  const projected = calls.map((event): Message => {
    const next = nextCalls.get(event);
    const resultEvent = results.get(JSON.stringify([event.runId, event.stepId ?? null, event.toolCallId]));
    const resultMessageId = (resultEvent?.payload as { messageId?: string } | undefined)?.messageId;
    const call = event.payload as Record<string, any>;
    const persisted = (resultMessageId ? byMessageId.get(resultMessageId) : undefined) ?? candidates.get(`tool-${event.toolCallId}`)?.find(message => {
      if (matched.has(message)) return false;
      const request = toolRecord(message).request;
      const runId = request?.runId;
      if (request?.stepId) return (!runId || runId === event.runId) && request.stepId === event.stepId;
      if (runId && runId !== event.runId) return false;
      return !reused.has(event.toolCallId) || message.createdAt >= event.createdAt && (!next || message.createdAt < next.createdAt);
    }) ?? legacy.get(JSON.stringify([call.name, call.arguments ?? {}]))?.find(message => {
      const runId = toolRecord(message).request?.runId;
      return !matched.has(message) && (!runId || runId === event.runId);
    });
    if (persisted) matched.add(persisted);
    const finished = ended.has(event.runId) || !active;
    const approvalKey = JSON.stringify([event.runId, event.stepId ?? null, event.toolCallId]);
    const hasPendingApproval = !resultEvent && pending.has(approvalKey);
    const awaiting = !finished && active && hasPendingApproval;
    const interruptedApproval = !resultEvent && (interruptedApprovals.has(approvalKey) || hasPendingApproval && (finished || !active));
    const processId = !resultEvent && !finished && active ? processes.get(approvalKey) : undefined;
    const runningProcess = processId ? { data: { processId, processState: 'running' }, metadata: { family: 'harness' } } : undefined;
    // A live row only carries output. The journal owns the request, and once
    // the call has settled its result, decision and file changes as well.
    // Connected agents never save rows of their own, whatever ID theirs has.
    const transient = persisted && (event.stepId === 'external_tool' || isTransient(persisted));
    if (persisted && !(transient && resultEvent) && (persisted.status !== 'streaming' || !resultEvent)) {
      if (!transient && persisted.status !== 'streaming') return persisted;
      return recordedCall(persisted, event, awaiting ? 'awaiting' : finished || interruptedApproval ? 'ended' : '', runningProcess);
    }
    const cached = replay.get(event);
    if (cached && cached.result === resultEvent && cached.processId === processId && cached.ended === finished && cached.awaiting === awaiting && cached.interruptedApproval === interruptedApproval) return cached.message;
    const result = resultEvent?.payload as Record<string, any> | undefined;
    const asked = unwrappedCall(call.name, call.arguments);
    const message: Message = {
      id: toolOperationId(event.toolCallId ?? event.id, event.runId, event.stepId), conversationId: event.conversationId, role: 'tool', reasoning: '', createdAt: event.createdAt,
      status: result ? 'complete' : finished || interruptedApproval ? 'interrupted' : 'streaming',
      content: JSON.stringify({ request: { ...call, callId: event.toolCallId, runId: event.runId, stepId: event.stepId, name: result?.name ?? asked.name, arguments: asked.args, decision: result?.decision ?? (awaiting ? 'pending' : finished ? undefined : call.decision) }, result: result ? result.result ?? result : runningProcess ?? {} }),
    };
    replay.set(event, { result: resultEvent, processId, ended: finished, awaiting, interruptedApproval, message });
    return message;
  });
  return [...projected, ...messages.filter(message => message.role === 'tool' && !matched.has(message) && !isPlanMessage(message))];
}

/** The row a live tool stream creates. Saved rows have database IDs. */
function isTransient(message: Message) {
  const request = toolRecord(message).request;
  return Boolean(request?.callId) && message.id === toolOperationId(request.callId, request.runId, request.stepId);
}

const merged = new WeakMap<Message, { event: SessionEvent; state: string; process?: string; message: Message }>();

/** Completes a live row with what the journal knows about its call. The same
 * inputs return the same object, so an unchanged row does not render again. */
function recordedCall(live: Message, event: SessionEvent, state: '' | 'awaiting' | 'ended', process?: { data: { processId: string } }): Message {
  const cached = merged.get(live);
  if (cached && cached.event === event && cached.state === state && cached.process === process?.data.processId) return cached.message;
  const record = toolRecord(live), request = record.request ?? {};
  const payload = event.payload as Record<string, any>;
  const call = unwrappedCall(payload.name ?? request.name, payload.arguments);
  const message: Message = {
    ...live, status: state === 'ended' && live.status === 'streaming' ? 'interrupted' : live.status,
    content: JSON.stringify({ ...record, result: process ?? record.result, request: {
      ...payload, ...request, name: request.name ?? call.name, arguments: { ...withoutNulls(request.arguments), ...call.args },
      ...(state === 'awaiting' && { decision: 'pending' }),
    } }),
  };
  merged.set(live, { event, state, process: process?.data.processId, message });
  return message;
}

const withoutNulls = (value: unknown) => Object.fromEntries(Object.entries(value ?? {}).filter(([, entry]) => entry != null));

const drafts = new Map<string, { payload: string; message: Message }>();
const MAX_DRAFTS = 64;

/** A call the model is still writing, as the row it is about to become. Its ID
 * and key match the live call, so the row stays in place when the call starts. */
export function draftTool(item: TurnItem, conversationId: string, interrupted: boolean): Message {
  const { callId, name, arguments: args, lines } = item.payload;
  const payload = JSON.stringify([callId, name, args, lines, interrupted]);
  const cached = drafts.get(item.id);
  if (cached?.payload === payload) return cached.message;
  const id = typeof callId === 'string' && callId ? toolOperationId(callId, item.runId, item.stepId) : item.id;
  const message: Message = { id, conversationId, role: 'tool', reasoning: '', createdAt: item.startedAt, status: interrupted ? 'interrupted' : 'streaming',
    content: JSON.stringify({ request: { ...(typeof callId === 'string' && { callId }), runId: item.runId, stepId: item.stepId, name, arguments: args, draft: true, lines }, result: {} }) };
  drafts.set(item.id, { payload, message });
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  return message;
}

/** Unjournaled settlements retain a place in the same chronological feed. */
export function sequencedTools(events: SessionEvent[], tools: Message[]): Map<number, Message> {
  const calls = toolCalls(events);
  const entries = new Map(calls.map((event, index) => [event.seq, tools[index]]));
  // A restored long turn may have hundreds of rows before the first loaded
  // event. Allocate fractional positions once, without probing prior rows.
  const extra = tools.slice(calls.length);
  for (const [index, message] of extra.entries()) {
    const next = events.find(event => event.createdAt > message.createdAt);
    const before = next?.seq ?? (events[events.length - 1]?.seq ?? 0) + 1;
    const seq = before - 1 + (index + 1) / (extra.length + 1);
    entries.set(seq, message);
  }
  const owned = new Map<string, { seq: number; message: Message; frames: Map<number, unknown> }>();
  for (const [seq, message] of entries) {
    const record = toolRecord(message), request = record.request ?? {}, result = record.result ?? {}, data = result.data ?? result;
    if (!['process_start', 'shell_run', 'process_poll', 'process_write', 'process_stop'].includes(request.name)) continue;
    const id = typeof data.id === 'string' ? data.id : typeof data.processId === 'string' ? data.processId : undefined;
    if (!id) continue;
    const key = `${message.conversationId}\0${id}`;
    let prior = owned.get(key);
    if (!prior) { prior = { seq, message, frames: new Map() }; owned.set(key, prior); }
    for (const frame of Array.isArray(data.output) ? data.output : []) if (typeof frame.cursor === 'number') prior.frames.set(frame.cursor, frame);
    if (prior.message === message) continue;
    const first = toolRecord(prior.message), firstData = first.result?.data ?? first.result ?? {};
    const mergedData = { ...firstData, ...data, output: [...prior.frames.values()] };
    const merged = { ...prior.message, status: message.status, content: JSON.stringify({ ...first, result: result.data ? { ...result, data: mergedData } : mergedData }) };
    entries.set(prior.seq, merged);
    entries.delete(seq);
  }
  return entries;
}
function isPlanMessage(message: Message) {
  const value = toolRecord(message); return isPlanStateTool(value.request?.name ?? value.name ?? '', value.request?.arguments);
}
/** Only split journal commentary when it is an exact prefix of the saved answer.
 * This keeps old or mismatched journals from duplicating model output. A journal
 * loaded without its turn's start may begin at a later note; everything before
 * that note is then earlier commentary. */
export function activitySegments(events: SessionEvent[], content: string): { seq: number; content: string }[] {
  const segments = prefixSegments(events, content);
  if (segments.length || !events.length || events.some(event => event.eventType === 'turn_start')) return segments;
  const first = events.find(event => event.eventType === 'model_response' && (event.payload as { final?: unknown }).final === false
    && String((event.payload as { content?: unknown }).content ?? '').trim().length >= 24);
  if (!first) return [];
  const at = content.indexOf((first.payload as { content: string }).content.trim());
  const preface = at > 0 ? content.slice(0, at).trim() : '';
  if (!preface) return [];
  const rest = prefixSegments(events.filter(event => event.seq >= first.seq), content.slice(at));
  return rest.length ? [{ seq: events[0].seq - .5, content: preface }, ...rest] : [];
}
function prefixSegments(events: SessionEvent[], content: string): { seq: number; content: string }[] {
  const segments: { seq: number; content: string }[] = [];
  let remaining = content;
  for (const event of events) {
    if (event.eventType !== 'model_response') continue;
    const payload = event.payload as { content?: unknown; final?: unknown };
    if (payload.final !== false || typeof payload.content !== 'string' || !payload.content.trim()) continue;
    const text = payload.content.trim();
    if (!remaining.trimStart().startsWith(text)) return [];
    segments.push({ seq: event.seq, content: text });
    remaining = remaining.trimStart().slice(text.length);
  }
  return segments;
}
