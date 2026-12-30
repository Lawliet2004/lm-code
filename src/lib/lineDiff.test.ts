import { expect, it } from 'vitest';
import { lineDiff } from './lineDiff';

it('keeps shared lines as context around the one that changed', () => {
  const before = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].join('\n');
  expect(lineDiff(before, before.replace('five', 'FIVE'))).toBe([
    '@@ -2,7 +2,7 @@', ' two', ' three', ' four', '-five', '+FIVE', ' six', ' seven', ' eight',
  ].join('\n'));
});

it('puts distant changes in parts of their own with real line numbers', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const after = lines.flatMap((line, index) => index === 1 ? ['added', line] : index === 25 ? [] : [line]);
  expect(lineDiff(lines.join('\n'), after.join('\n')).split('\n').filter(line => !line.startsWith(' '))).toEqual([
    '@@ -1,4 +1,5 @@', '+added', '@@ -23,7 +24,6 @@', '-line 26',
  ]);
});

it('lists what was removed before what replaced it', () => {
  expect(lineDiff('a\nb\nc', 'x\ny\nc').split('\n')).toEqual(['@@ -1,3 +1,3 @@', '-a', '-b', '+x', '+y', ' c']);
});

it('handles new, emptied and equal texts', () => {
  expect(lineDiff('', 'a\nb\n')).toBe('@@ -1,0 +1,2 @@\n+a\n+b');
  expect(lineDiff('a\n', '')).toBe('@@ -1,1 +1,0 @@\n-a');
  expect(lineDiff('same\n', 'same')).toBe('');
});

it('stays fast on texts that share nothing', () => {
  const text = (name: string) => Array.from({ length: 5000 }, (_, index) => `${name} ${index}`).join('\n');
  const started = performance.now();
  expect(lineDiff(text('a'), text('b')).split('\n')).toHaveLength(10_001);
  expect(performance.now() - started).toBeLessThan(1000);
});

/** Applies a patch strictly: every line it quotes must be where it says. */
function apply(before: string[], diff: string): string[] {
  const after: string[] = [];
  let at = 0;
  for (const row of diff ? diff.split('\n') : []) {
    const hunk = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(row);
    if (hunk) {
      const start = Number(hunk[1]) - 1;
      after.push(...before.slice(at, start));
      at = start;
      expect(after).toHaveLength(Number(hunk[3]) - 1);
      continue;
    }
    if (row[0] !== '+') expect(before[at++]).toBe(row.slice(1));
    if (row[0] !== '-') after.push(row.slice(1));
  }
  return [...after, ...before.slice(at)];
}

it('always turns the first text into the second', () => {
  const words = ['a', 'b', 'c', 'd'];
  let seed = 7;
  const next = () => (seed = seed * 16807 % 2147483647);
  for (let round = 0; round < 400; round++) {
    const before = Array.from({ length: next() % 40 }, () => words[next() % words.length]);
    // Mostly the same text with a few edits, like a real request.
    const after = before.flatMap(line => { const roll = next() % 12; return roll === 0 ? [] : roll === 1 ? ['new', line] : roll === 2 ? ['changed'] : [line]; });
    expect(apply(before, lineDiff(before.join('\n'), after.join('\n')))).toEqual(after);
  }
});
