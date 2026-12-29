import type { Message, SessionEvent } from './types';
/**
 * Events arrive in journal sequence. Binary search avoids scanning the whole journal per turn.
 * `newerUnloaded` means later turns exist that are not in `turns`. Their events
 * are left out, or they would all land on the last loaded turn.
 */
export function partitionActivity(turns: Message[][], events: SessionEvent[], newerUnloaded = false): SessionEvent[][] {
  const partitions: SessionEvent[][] = turns.map(() => []);
  const starts = turns.map(turn => turn.find(message => message.role === 'user')?.createdAt ?? 0);
  const messages = new Map(turns.flatMap((turn, index) => turn.map(message => [message.id, index] as const)));
  const runs = new Map<string, number>();
  const unloadedRuns = new Set<string>();
  let nextTurnAt = Infinity;
  if (newerUnloaded) {
    const lastTurn = turns[turns.length - 1];
    const lastMessageAt = lastTurn?.[lastTurn.length - 1].createdAt ?? 0;
    for (const event of events) {
      if (event.eventType !== 'user_msg') continue;
      const id = (event.payload as { messageId?: string } | null)?.messageId;
      if (!id || messages.has(id) || event.createdAt < lastMessageAt) continue;
      if (event.runId) unloadedRuns.add(event.runId);
      nextTurnAt = Math.min(nextTurnAt, event.createdAt);
    }
  }
  for (const event of events) {
    if (!event.runId || !['user_msg', 'turn_start', 'turn_end', 'model_round_resumed'].includes(event.eventType)) continue;
    const payload = event.payload as { messageId?: string; failedMessageId?: string } | null;
    const index = messages.get(payload?.messageId ?? payload?.failedMessageId ?? '');
    if (index !== undefined) runs.set(event.runId, index);
  }
  for (const event of events) {
    const explicit = event.runId ? runs.get(event.runId) : undefined;
    if (explicit !== undefined) {
      partitions[explicit].push(event);
      continue;
    }
    if (event.runId && unloadedRuns.has(event.runId)) continue;
    let low = 0, high = starts.length;
    const timestamp = event.createdAt;
    if (timestamp >= nextTurnAt) continue;
    while (low < high) { const middle = (low + high) >>> 1; if (starts[middle] <= timestamp) low = middle + 1; else high = middle; }
    if (low > 0) partitions[low - 1].push(event);
  }
  return partitions;
}
