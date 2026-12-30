import { describe, expect, it } from 'vitest';
import { settleMarkdown } from './liveMarkdown';

describe('markdown that is still arriving', () => {
  it('closes emphasis and code', () => {
    expect(settleMarkdown('Use **bold wor')).toBe('Use **bold wor**');
    expect(settleMarkdown('Use **bold ')).toBe('Use **bold**');
    expect(settleMarkdown('Use *soft* and `npm te')).toBe('Use *soft* and `npm te`');
    expect(settleMarkdown('A ~~wrong')).toBe('A ~~wrong~~');
    expect(settleMarkdown('**Read `src/a')).toBe('**Read `src/a`**');
    expect(settleMarkdown('***both')).toBe('***both***');
  });

  it('keeps markers back until something follows them', () => {
    expect(settleMarkdown('Use **')).toBe('Use ');
    expect(settleMarkdown('Use `')).toBe('Use ');
    expect(settleMarkdown('Three things:\n-')).toBe('Three things:');
    expect(settleMarkdown('Three things:\n\n- one\n-')).toBe('Three things:\n\n- one');
    expect(settleMarkdown('Three things:\n\n1.')).toBe('Three things:\n');
    expect(settleMarkdown('Text\n---')).toBe('Text');
    expect(settleMarkdown('Text\n\n##')).toBe('Text\n');
    expect(settleMarkdown('Text\n\n```ts')).toBe('Text\n\n');
    expect(settleMarkdown('Text\n\n```ts\n')).toBe('Text\n\n```ts\n');
  });

  it('shows the words of a link before its address is complete', () => {
    expect(settleMarkdown('See [Vitest do')).toBe('See Vitest do');
    expect(settleMarkdown('See [Vitest docs](https://vitest.dev/gu')).toBe('See Vitest docs');
    expect(settleMarkdown('See **[Vitest docs](https://v')).toBe('See **Vitest docs**');
    expect(settleMarkdown('Look: ![chart](https://e')).toBe('Look: ');
    expect(settleMarkdown('See **[')).toBe('See ');
    expect(settleMarkdown('See [Vitest docs](https://vitest.dev) now')).toBe('See [Vitest docs](https://vitest.dev) now');
  });

  it('waits for a table to be one', () => {
    expect(settleMarkdown('Results:\n\n| Name | Time')).toBe('Results:');
    expect(settleMarkdown('Results:\n\n| Name | Time |\n|---')).toBe('Results:\n\n| Name | Time |\n|---');
    expect(settleMarkdown('| Name | Time |\n')).toBe('');
    expect(settleMarkdown('| Name | Time |\n| --- | --- |\n| a | 1')).toBe('| Name | Time |\n| --- | --- |\n| a | 1');
  });

  it('leaves finished text, code and plain symbols alone', () => {
    for (const text of ['Use **bold** and `code`.', 'It is 2 * 3 * 4', 'snake_case_name and a_b', 'Plain text', '',
      '```ts\nconst a = b ** c;\n', 'Text\n\n```sh\necho `date', 'Escaped \\*star', '- one **bold**\n- two', 'A [1] note', '``a `b` c`` done']) {
      expect(settleMarkdown(text)).toBe(text);
    }
  });

  it('does not carry a marker from one item into the next', () => {
    expect(settleMarkdown('- a * b\n- **c')).toBe('- a * b\n- **c**');
    expect(settleMarkdown('- one **open\n- two')).toBe('- one **open\n- two');
  });

  it('never makes a long answer slow to show', () => {
    const answer = 'Some **bold** text with `code` and [a link](https://example.com).\n\n'.repeat(400);
    const began = performance.now();
    for (let end = answer.length - 60; end < answer.length; end++) settleMarkdown(answer.slice(0, end));
    expect(performance.now() - began).toBeLessThan(400);
  });
});
