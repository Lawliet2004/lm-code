import { EditorSelection, EditorState } from '@codemirror/state';
import { expect, it } from 'vitest';
import { selectedSource } from './CodeEditor';

it('keeps paths, Unicode and exact editor line ranges including a selection ending at the next line start', () => {
  const doc = 'a\nbé\ncd\ne';
  const source = (anchor: number, head: number) => selectedSource(
    EditorState.create({ doc, selection: { anchor, head } }), 'src/a file.ts');
  expect(source(2, 5)).toBe('src/a file.ts:2\nbé\n');
  expect(source(7, 2)).toBe('src/a file.ts:2-3\nbé\ncd');
  expect(source(0, 0)).toBe('');
});

it('keeps separate ranges without attaching the code between them', () => {
  const state = EditorState.create({
    doc: 'first\nprivate\nlast',
    selection: EditorSelection.create([EditorSelection.range(0, 5), EditorSelection.range(14, 18)]),
    extensions: [EditorState.allowMultipleSelections.of(true)],
  });
  expect(selectedSource(state, 'test.ts')).toBe('test.ts:1\nfirst\n\ntest.ts:3\nlast');
});
