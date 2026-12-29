import { expect, it } from 'vitest';
import { partitionActivity } from './activity';
import type { Message, SessionEvent } from './types';
it('partitions a long journal with one timestamp read per event', () => {
  const turns = Array.from({ length: 1000 }, (_, i) => [{ id: String(i), role: 'user', createdAt: i * 10 } as Message]);
  let reads = 0;
  const events = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), get createdAt() { reads++; return i * 2; } } as SessionEvent));
  const result = partitionActivity(turns, events);
  expect(result).toHaveLength(1000);
  expect(result.every(part => part.length === 5)).toBe(true);
  expect(reads).toBe(5000);
});
it('does not give the last loaded turn the activity of newer turns that are not loaded', () => {
  const turns = [[{ id: 'u1', role: 'user', createdAt: 10 }, { id: 'a1', role: 'assistant', createdAt: 12 }] as Message[]];
  const events = [
    { id: 'e1', runId: 'r1', eventType: 'user_msg', payload: { messageId: 'u1' }, createdAt: 10 },
    { id: 'e2', runId: 'r1', eventType: 'turn_end', payload: {}, createdAt: 15 },
    { id: 'e3', runId: 'r2', eventType: 'user_msg', payload: { messageId: 'u2' }, createdAt: 20 },
    { id: 'e4', runId: 'r2', eventType: 'turn_end', payload: {}, createdAt: 25 },
    { id: 'e5', runId: null, eventType: 'reasoning', payload: {}, createdAt: 26 },
  ] as unknown as SessionEvent[];
  expect(partitionActivity(turns, events)[0]).toHaveLength(5);
  expect(partitionActivity(turns, events, true)[0].map(event => event.id)).toEqual(['e1', 'e2']);
});
