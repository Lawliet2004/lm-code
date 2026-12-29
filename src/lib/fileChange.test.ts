import { expect, it } from 'vitest';
import { changeKind, changeSummary, changeWords, editKind } from './fileChange';

const change = (kind: string, path = 'a.ts') => ({ path, kind });

it('reads the change names of LM Code and connected agents as one vocabulary', () => {
  expect(['create', 'add', 'added'].map(kind => changeKind(change(kind)))).toEqual(['create', 'create', 'create']);
  expect(['delete', 'removed'].map(kind => changeKind(change(kind)))).toEqual(['delete', 'delete']);
  expect(['edit', 'update', 'modified'].map(kind => changeKind(change(kind)))).toEqual(['edit', 'edit', 'edit']);
  expect(changeKind({ kind: 'edit', destination: 'b.ts' })).toBe('move');
});

it('prefers what was recorded over what the tool is called', () => {
  expect(editKind('workspace_write_file')).toBe('write');
  expect(editKind('write_file', {}, [change('create')])).toBe('create');
  expect(editKind('write_file', {}, [change('edit')])).toBe('edit');
  expect(editKind('apply_patch', { changes: [change('create')] })).toBe('create');
  expect(editKind('apply_patch', {}, [change('create'), change('delete', 'b.ts')])).toBe('edit');
  expect(editKind('delete_file')).toBe('delete');
  expect(editKind('unknown', { acpKind: 'delete' })).toBe('delete');
});

it('keeps a move a move, although it is recorded as a create and a delete', () => {
  expect(editKind('move_file', {}, [change('create', 'b.ts'), change('delete')])).toBe('move');
  expect(changeWords('move')).toMatchObject({ ask: 'Move', live: 'Moving', done: 'Moved' });
});

it('summarizes a shared outcome and does not guess that a write made a new file', () => {
  expect(changeSummary(['create', 'create'])).toBe('Created 2 files');
  expect(changeSummary(['create', 'edit'])).toBe('Edited 2 files');
  expect(changeSummary(['delete'])).toBe('Deleted 1 file');
  expect(changeSummary(['write'])).toBe('Edited 1 file');
});
