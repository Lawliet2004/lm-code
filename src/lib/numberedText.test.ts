import { expect, it } from 'vitest';
import { splitNumberedText } from './numberedText';

it('separates consecutive line numbers from the source', () => {
  expect(splitNumberedText('9: a\n10:   b: c\n11: \n12: 3: d')).toEqual({ text: 'a\n  b: c\n\n3: d', firstLine: 9 });
  expect(splitNumberedText('1: a\n2:\n')).toEqual({ text: 'a\n\n', firstLine: 1 });
});

it('leaves text alone unless every line belongs to one numbered run', () => {
  for (const text of ['', 'const a = 1;', '1: a\n3: c', '1: a\nplain', '80: http\n443: https']) {
    expect(splitNumberedText(text)).toEqual({ text });
  }
});
