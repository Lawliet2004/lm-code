import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeTool, lookSummary, lookTargets, relativePath, statusWords } from './toolWords';

const say = (name: string, args = {}, options = {}) => {
  const words = describeTool(name, args, options);
  return [words.ask, words.live, words.done].map(verb => `${verb} ${words.target}`.trim());
};

describe('describeTool', () => {
  it('keeps one wording from the request to the result', () => {
    expect(say('workspace_read_file', { path: 'src/a.ts' })).toEqual(['Read src/a.ts', 'Reading src/a.ts', 'Read src/a.ts']);
    expect(say('workspace_read_files', { files: [{ path: 'a.ts' }, { path: 'b.ts' }] })[2]).toBe('Read 2 files');
    expect(say('workspace_search_content', { query: 'NoteList' })).toEqual(['Search for NoteList', 'Searching for NoteList', 'Searched for NoteList']);
    expect(say('workspace_glob_files', { pattern: 'src/**/*.tsx' })[2]).toBe('Found files matching src/**/*.tsx');
    expect(say('workspace_list_files', { path: '.' })[1]).toBe('Listing the project folder');
    expect(say('workspace_create_file', { path: 'src/new.ts' })).toEqual(['Create src/new.ts', 'Creating src/new.ts', 'Created src/new.ts']);
    expect(say('workspace_edit_file', { path: 'src/a.ts' })[1]).toBe('Editing src/a.ts');
    expect(say('git_commit', { message: 'Fix search\n\nDetails' })[2]).toBe('Committed Fix search');
  });
  it('says what memory was used for', () => {
    expect(say('memory_recall')).toEqual(['Check memory', 'Checking memory', 'Checked memory']);
    expect(say('memory_teach', { fact: 'Run npm test.' })[2]).toBe('Saved to memory Run npm test.');
    expect(describeTool('memory_recall').kind).toBe('memory');
  });
  it('looks through the wrapper that calls a deferred tool', () => {
    expect(say('tool_invoke', { name: 'memory_recall', arguments: {} })[1]).toBe('Checking memory');
    expect(say('tool_invoke')[1]).toBe('Using a tool');
  });
  it('reads connected agents the same way', () => {
    const root = '/home/me/app';
    expect(say('Read', { file_path: `${root}/src/a.ts` }, { root })[2]).toBe('Read src/a.ts');
    expect(say('fileChange', { changes: [{ path: `${root}/src/new.ts`, kind: { type: 'add' } }] }, { root })[1]).toBe('Creating src/new.ts');
    expect(say('mcp__linear__get_issue', { id: 'A-1' })[2]).toBe('Used Linear · get issue');
    expect(say('mcpToolCall', { server: 'linear', tool: 'get_issue' })[1]).toBe('Using Linear · get issue');
    expect(say('Read src/app.ts', { acpKind: 'other' })[2]).toBe('Read src/app.ts');
    expect(say('webSearch', { query: 'mark element' })[2]).toBe('Searched the web mark element');
    expect(say('WebFetch', { url: 'https://www.example.com/docs/a' })[2]).toBe('Opened example.com/docs/a');
  });
  it('shows commands without their shell and names the ones that only look', () => {
    expect(describeTool('commandExecution', { command: `/bin/bash -lc 'npm test'` })).toMatchObject({ kind: 'command', done: '', target: 'npm test', mono: true });
    expect(describeTool('commandExecution', { command: `/bin/bash -lc "sed -n '1,9p' a.ts"`, commandActions: [{ type: 'read', path: 'a.ts' }] }))
      .toMatchObject({ kind: 'read', done: 'Read', target: 'a.ts' });
    expect(describeTool('Bash', { command: 'rg -n "NoteList" src' })).toMatchObject({ kind: 'search', done: 'Searched for', target: 'NoteList' });
    expect(describeTool('Bash', { command: 'cat a.ts b.ts' })).toMatchObject({ kind: 'command', target: 'cat a.ts b.ts', looks: [{ kind: 'read' }, { kind: 'read' }] });
    expect(describeTool('Bash', { command: 'cat a.ts && rm a.ts' }).looks).toBeUndefined();
  });
  it('reads an unfamiliar tool as words', () => {
    expect(say('publishRelease_notes')[2]).toBe('Used publish release notes');
    expect(say('lookup', {}, { connector: 'Research server' })[2]).toBe('Used Research server · lookup');
    // A server's version of a familiar tool still reads as what it does.
    expect(say('read_file', { path: 'a.md' }, { connector: 'Files' })[2]).toBe('Read a.md');
    expect(say('search', { query: 'plans' }, { connector: 'Notion' })[2]).toBe('Used Notion · search');
  });
});

/** A new backend tool without words here would show up as an identifier. */
it('has words for every built-in tool', () => {
  const root = 'src-tauri/src';
  const guard = readFileSync(join(root, 'enterprise/guard.rs'), 'utf8');
  const classes = guard.slice(guard.indexOf('let list = match name'), guard.indexOf('Class::Does(list)'));
  const names = [...new Set([...classes.matchAll(/"([a-z][a-z_]+[a-z])"/g)].map(match => match[1]))].filter(name => name !== 'workspace_');
  expect(names.length).toBeGreaterThan(80);
  expect(readdirSync(root)).toContain('harness.rs');
  const generic = names.filter(name => describeTool(name, { command: undefined }).ask === 'Use');
  expect(generic).toEqual([]);
});

it('summarizes what a group looked at', () => {
  const read = (target: string) => ({ kind: 'read' as const, target });
  expect(lookSummary([read('a.ts'), read('b.ts'), read('a.ts')])).toBe('Read 2 files');
  expect(lookSummary([read('a.ts'), read('b.ts')], true)).toBe('Reading 2 files');
  expect(lookSummary([read('a.ts'), { kind: 'search', target: 'x' }, { kind: 'search', target: 'y' }])).toBe('Explored 1 file, 2 searches');
  expect(lookSummary([{ kind: 'web', target: 'x' }, { kind: 'page', target: 'example.com' }])).toBe('Explored 1 web search, 1 web page');
  expect(lookTargets([read('src/a.ts'), read('src/a.ts'), { kind: 'search', target: 'x' }])).toBe('a.ts, x');
});

it('shortens only paths inside the project', () => {
  expect(relativePath('/app/src/a.ts', '/app')).toBe('src/a.ts');
  expect(relativePath('/application/a.ts', '/app')).toBe('/application/a.ts');
  expect(relativePath('C:\\app\\src\\a.ts', 'C:\\app')).toBe('src\\a.ts');
});

it('never puts an identifier in the status line', () => {
  for (const activity of ['Executing workspace_read_file', 'Running tool…', 'commandExecution', 'Finished shell_run', 'Awaiting approval: Bash', '']) {
    expect(statusWords(activity), activity).toEqual({});
  }
  expect(statusWords('Preparing request…')).toEqual({ phase: 'Preparing request' });
  expect(statusWords('Checking remaining work…')).toEqual({ label: 'Checking remaining work…' });
  expect(statusWords('Reading src/App.tsx')).toEqual({ label: 'Reading src/App.tsx' });
});
