import { expect, it, vi } from 'vitest';
import { createMessageStream, textBefore } from './messageStream';
import type { ChatEvent, Message } from './types';

it('replaces pending deltas without losing interleaved messages or leaking frames', () => {
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(100);
    let rows: Message[] = [];
    const stream = createMessageStream('chat', apply => { rows = apply(rows); }, new Set());
    stream.accept({messageId:'a', content:'one', reasoning:''});
    stream.accept({messageId:'a', content:'stale', reasoning:''});
    stream.accept({messageId:'b', content:'other', reasoning:'reason'});
    stream.accept({messageId:'a', content:'replacement', reasoning:'', replaceDraft:true});
    stream.accept({messageId:'a', content:'!', reasoning:''});
    stream.flushPendingDeltas();
    vi.advanceTimersByTime(100);
    expect(rows.map(row => [row.id, row.content, row.reasoning])).toEqual([['a','replacement!',''],['b','other','reason']]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('keeps the end of a sentence with it when a call overtakes the last batch of text', () => {
  let rows: Message[] = [];
  const stream = createMessageStream('chat', apply => { rows = apply(rows); }, new Set());
  const text = (content: string, stepId: string) => stream.accept({ messageId: 'a', content, reasoning: '', runId: 'run', stepId });
  const draft = (id: string, stepId: string) => stream.accept({ messageId: 'a', content: '', reasoning: '', runId: 'run', stepId,
    item: { payload: { item: { id, kind: 'tool', payload: { callId: `call-${id}`, name: 'read_file' } } } } } as unknown as ChatEvent);
  text('I will look at the lis', 'one');
  draft('first', 'one');
  draft('second', 'one');
  text('t first.', 'one');
  stream.flushPendingDeltas();
  const sentence = 'I will look at the list first.';
  expect(rows[0].content).toBe(sentence);
  expect([textBefore.get('first'), textBefore.get('second')]).toEqual([sentence.length, sentence.length]);

  // The next round's text follows those calls.
  text('\n\nNow the edit.', 'two');
  draft('third', 'two');
  stream.flushPendingDeltas();
  expect([textBefore.get('first'), textBefore.get('third')]).toEqual([sentence.length, rows[0].content.length]);
});
