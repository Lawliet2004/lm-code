import { describe, expect, it } from 'vitest';
import { composerSegments, hasMarkup, type Mark } from './composerMarkup';

const find = (text: string, kind: Mark) => composerSegments(text).filter(segment => segment.kind === kind).map(segment => segment.text);

describe('composerSegments', () => {
  it('keeps every character in place', () => {
    for (const text of ['', 'plain', '# A **b** `c`\n\n> q\n- [ ] x\n1. y\n```ts\n**no**\n```\nend', '***both*** ~~no~~ [a](b) https://x.dev/y) @src/a.ts $skill', '*** * ** _ __ ` ``', 'snake_case_name 2*3*4', '```\nopen\n\n'])
      expect(composerSegments(text).map(segment => segment.text).join('')).toBe(text);
  });
  it('styles what will be formatted when it is sent', () => {
    expect(find('a **b c** d', 'bold')).toEqual(['b c']);
    expect(find('a *b* and _c_', 'italic')).toEqual(['b', 'c']);
    expect(find('use `npm run` now', 'code')).toEqual(['npm run']);
    expect(find('## Title here', 'heading')).toEqual(['Title here']);
    expect(find('see [docs](https://a.dev)', 'link')).toEqual(['docs']);
    expect(find('1. one\n- [x] two', 'bullet')).toEqual(['1. ', '- [x] ']);
    expect(find('/review the @src/app.ts file', 'mention')).toEqual(['/review', '@src/app.ts']);
  });
  it('leaves names, sums and code alone', () => {
    expect(composerSegments('snake_case_name and 2*3*4 and a@b.c')).toEqual([{ kind: 'text', text: 'snake_case_name and 2*3*4 and a@b.c' }]);
    expect(find('```\n**x**\n```', 'bold')).toEqual([]);
    expect(find('`**x**`', 'bold')).toEqual([]);
    expect(find('not at the start /review', 'mention')).toEqual([]);
  });
  it('stays out of the way of plain and very long drafts', () => {
    expect(hasMarkup('Just a sentence, with a comma.')).toBe(false);
    expect(hasMarkup('**bold**')).toBe(true);
    expect(hasMarkup('**bold** '.repeat(2000))).toBe(false);
  });
});
