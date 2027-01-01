import { describe, expect, it } from 'vitest';
import { finishedBlocks, visibleAnswer } from './responseStreaming';

describe('finishedBlocks', () => {
  it('waits for the blank line after a paragraph', () => {
    expect(finishedBlocks('One sentence.')).toBe('');
    expect(finishedBlocks('One.\n\nTwo is not')).toBe('One.\n\n');
    expect(finishedBlocks('One.\n\nTwo.\n\n')).toBe('One.\n\nTwo.\n\n');
  });
  it('shows a code block only when its fence closes, and the text above it right away', () => {
    const open = 'Run this:\n```sh\nnpm test\n\nnpm start\n';
    expect(finishedBlocks(open)).toBe('Run this:\n');
    expect(finishedBlocks(open + '```')).toBe('Run this:\n');
    expect(finishedBlocks(open + '```\nThen')).toBe(open + '```\n');
  });
  it('never loses text once the answer is finished', () => {
    const text = 'One.\n\n```js\nlet a;';
    expect(visibleAnswer(text, 'paragraphs', false)).toBe(text);
    expect(visibleAnswer(text, 'complete', false)).toBe(text);
    expect(visibleAnswer(text, 'complete', true)).toBe('');
    expect(visibleAnswer(text, 'token', true)).toBe(text);
  });
});
