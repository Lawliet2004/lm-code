import { expect, it, vi } from 'vitest';
import { createMessageStream } from './messageStream';
import type { Message } from './types';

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
