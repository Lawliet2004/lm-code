import { expect, it } from 'vitest';
import { resultAmount } from './toolResult';
import { describeTool } from './toolWords';

const amount = (name: string, data: Record<string, unknown>, args = {}) => resultAmount(name, describeTool(name, args), data, args);

it('counts the list a tool filled, not the ones it left empty', () => {
  // File searches always return `matches`, and only content searches fill it.
  expect(amount('workspace_glob_files', { matches: [], hits: [], results: [{}, {}] })).toBe('2 results');
  expect(amount('workspace_search_content', { matches: [{}], results: [] })).toBe('1 result');
  expect(amount('workspace_search_content', { matches: [], results: [] })).toBe('no results');
  expect(amount('workspace_search_content', { matches: [{}, {}], hasMore: true })).toBe('2 results shown');
  expect(amount('workspace_list_files', { entries: [{}, {}, {}] })).toBe('3 items');
});
it('says what memory and Git reported', () => {
  expect(amount('memory_recall', { facts: [{ fact: 'a' }] })).toBe('1 fact');
  expect(amount('memory_recall', { facts: [] })).toBe('nothing saved yet');
  expect(amount('git_status', { files: [{}, {}] })).toBe('2 changes');
  expect(amount('git_status', { files: [] })).toBe('no changes');
  expect(amount('check_report', { report: { counts: { passed: 38, failed: 1 } } })).toBe('1 failed, 38 passed');
});
it('stays quiet when there is nothing to count', () => {
  expect(amount('workspace_edit_file', { path: 'a.ts' })).toBeUndefined();
  expect(resultAmount('memory_recall', describeTool('memory_recall'), null)).toBeUndefined();
});
