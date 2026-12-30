import { expect, it } from 'vitest';
import { approvalPreview, type PreviewOptions } from './approvalPreview';
import type { ToolApproval } from './types';

const root = '/home/me/app';
const hash = 'a'.repeat(64);
const preview = (connector: string, name: string, args: Record<string, unknown>, options: PreviewOptions = {}, extra: Partial<ToolApproval> = {}) =>
  approvalPreview({ id: 'request', connector, name, arguments: args, ...extra }, { root, ...options });

it('reads each of the workspace edit tools as the change it makes', () => {
  const edit = preview('Workspace', 'edit_file', { path: 'src/a.ts', old_text: 'const a = 1;\nconst b = 2;', new_text: 'const a = 1;\nconst b = 3;', expected_sha256: hash });
  expect(edit).toMatchObject({ title: 'Edit src/a.ts?', note: 'This changes a file on your computer.', rest: {} });
  expect(edit.changes).toEqual([{ path: 'src/a.ts', kind: 'edit', destination: undefined, placed: false, diffs: ['@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 3;'] }]);

  expect(preview('Workspace', 'edit_file', { path: 'a.ts', old_text: 'a', new_text: 'b', replace_all: true })).toMatchObject({ note: 'This changes every match in the file.', rest: {} });
  expect(preview('Workspace', 'multi_edit', { path: 'a.ts', edits: [{ old_text: 'a', new_text: 'b' }, { old_text: 'c', new_text: '' }] }).changes[0].diffs)
    .toEqual(['@@ -1,1 +1,1 @@\n-a\n+b', '@@ -1,1 +1,0 @@\n-c']);
  expect(preview('Workspace', 'write_file', { path: 'notes.md', content: '# Notes' })).toMatchObject({
    title: 'Write notes.md?', note: 'This writes the whole file. If it already exists, its contents are replaced.', changes: [{ content: '# Notes' }], rest: {} });
  expect(preview('Workspace', 'append_file', { path: 'notes.md', content: 'more' })).toMatchObject({ note: 'This adds text to the end of the file.', changes: [{ content: 'more' }], rest: {} });
  expect(preview('Workspace', 'move_file', { path: 'a.ts', destination: 'lib/a.ts', expected_sha256: hash })).toMatchObject({ title: 'Move a.ts → lib/a.ts?', note: 'This moves the file on your computer.', rest: {} });
  expect(preview('Workspace', 'delete_file', { path: 'a.ts', expected_sha256: hash })).toMatchObject({ title: 'Delete a.ts?', note: 'This deletes the file from your computer.', rest: {} });
  expect(preview('Workspace', 'delete_directory', { path: 'old', recursive: true, expected_tree_sha256: hash })).toMatchObject({ title: 'Delete old?', note: 'This deletes the folder and everything in it.', rest: {} });
});

it('says where a range of lines goes', () => {
  const lines = (start_line: number, end_line: number, new_text: string) => preview('Workspace', 'edit_lines', { path: 'a.ts', start_line, end_line, new_text });
  expect(lines(10, 14, 'x\ny\n')).toMatchObject({ title: 'Edit a.ts?', rest: {}, changes: [{ place: 'Replaces lines 10–14 with', placed: true, diffs: ['@@ -10,0 +10,2 @@\n+x\n+y'] }] });
  expect(lines(10, 9, 'x').changes[0].place).toBe('Adds before line 10');
  expect(lines(10, 10, '').changes[0]).toMatchObject({ place: 'Removes line 10', diffs: [] });
});

it('lists every file of a patch with what happens to it', () => {
  const patch = preview('Workspace', 'apply_patch', { changes: [
    { kind: 'edit', path: 'a.ts', expected_sha256: hash, replacements: [{ old_text: '1', new_text: '2' }] },
    { kind: 'create', path: 'b.ts', content: 'new' },
    { kind: 'delete', path: 'c.ts', expected_sha256: hash },
  ] });
  expect(patch).toMatchObject({ title: 'Edit 3 files?', note: 'This changes 3 files on your computer.', rest: {} });
  expect(patch.changes.map(change => [change.kind, change.path])).toEqual([['edit', 'a.ts'], ['create', 'b.ts'], ['delete', 'c.ts']]);
});

it('reads the edits of connected agents', () => {
  const agent = { fromAgent: true };
  const codex = preview('Codex', 'fileChange', { threadId: 't', turnId: 'u', itemId: 'i', reason: 'Needs write access', changes: [
    { path: `${root}/src/a.ts`, kind: { type: 'update', move_path: `${root}/src/b.ts` }, diff: '@@ -1 +1 @@\n-a\n+b' },
  ] }, agent, { purpose: 'Needs write access' });
  expect(codex).toMatchObject({ title: 'Move src/a.ts → src/b.ts?', rest: {}, changes: [{ placed: true }] });
  // Codex sends the text of a new file, not a patch.
  expect(preview('Codex', 'fileChange', { changes: [{ path: `${root}/n.ts`, kind: { type: 'add' }, diff: 'one\ntwo\n' }] }, agent)).toMatchObject({ title: 'Create n.ts?', changes: [{ content: 'one\ntwo\n', diffs: [] }] });

  expect(preview('Claude', 'Edit', { file_path: `${root}/a.ts`, old_string: 'a', new_string: 'b', replace_all: false }, agent)).toMatchObject({ title: 'Edit a.ts?', rest: {} });
  expect(preview('Claude', 'MultiEdit', { file_path: `${root}/a.ts`, edits: [{ old_string: 'a', new_string: 'b', replace_all: false }] }, agent)).toMatchObject({ title: 'Edit a.ts?', rest: {} });
  expect(preview('Claude', 'Write', { file_path: '/etc/hosts', content: 'x' }, agent)).toMatchObject({ title: 'Write /etc/hosts?', note: expect.stringContaining('outside the project folder') });
  expect(preview('Claude', 'ExitPlanMode', { plan: '# Plan' }, agent)).toMatchObject({ title: 'Carry out this plan?', plan: '# Plan', rest: {} });

  const acp = { toolCallId: 'c', title: 'Edit a.ts', kind: 'edit', status: 'pending', locations: [{ path: `${root}/a.ts` }] };
  expect(preview('Copilot', 'Edit a.ts', { ...acp, content: [{ type: 'diff', path: `${root}/a.ts`, oldText: 'a', newText: 'b' }] }, agent)).toMatchObject({ title: 'Edit a.ts?', rest: {}, changes: [{ diffs: ['@@ -1,1 +1,1 @@\n-a\n+b'] }] });
  expect(preview('Grok', 'Edit a.ts', { ...acp, rawInput: { path: `${root}/a.ts`, old_string: 'a', new_string: 'b' } }, agent)).toMatchObject({ title: 'Edit a.ts?', rest: {} });
});

it('shows a command with everything that changes what it does', () => {
  expect(preview('Harness', 'shell_run', { command: 'npm test', cwd: 'web', timeout_secs: 60 })).toMatchObject({ title: 'Run this command?', command: 'npm test', cwd: 'web', rest: {} });
  // The project folder goes without saying. Any other folder does not.
  for (const cwd of ['.', root, `${root}/`]) expect(preview('Harness', 'shell_run', { command: 'ls', cwd })).toMatchObject({ cwd: undefined, rest: {} });
  expect(preview('Harness', 'shell_run', { command: 'ls', cwd: `${root}/web` }).cwd).toBe('web');
  expect(preview('Harness', 'shell_run', { command: 'ls', cwd: '/home/me/app-secrets' }).cwd).toBe('/home/me/app-secrets');
  expect(preview('Harness', 'process_start', { command: 'cat', stdin: 'yes\n' }).rest).toEqual({ stdin: 'yes\n' });
  expect(preview('Claude', 'Bash', { command: 'npm test', description: 'Run the tests', timeout: 1000, run_in_background: true }, { fromAgent: true }))
    .toMatchObject({ command: 'npm test', description: 'Run the tests', rest: { run_in_background: true } });
  expect(preview('Codex', 'commandExecution', { threadId: 't', command: 'curl x', cwd: root, reason: 'Needs the network', commandActions: [], networkApprovalContext: { host: 'x' } }, { fromAgent: true }, { purpose: 'Needs the network' }).rest)
    .toEqual({ networkApprovalContext: { host: 'x' } });
});

it('never hides a field it did not show', () => {
  const agent = { fromAgent: true };
  expect(preview('Codex', 'fileChange', { threadId: 't', status: 'pending', grantRoot: '/home/me', changes: [{ path: 'a', diff: '@@ -1 +1 @@\n-a\n+b' }] }, agent).rest).toEqual({ grantRoot: '/home/me' });
  expect(preview('Workspace', 'write_file_base64', { path: 'a.png', content_base64: 'AAAA' }).rest).toEqual({ content_base64: 'AAAA' });
  // A replacement that says more than its two texts stays as it was sent.
  const edits = [{ old_string: 'a', new_string: 'b', replace_all: true }];
  expect(preview('Claude', 'MultiEdit', { file_path: 'a.ts', edits }, agent)).toMatchObject({ rest: { edits }, changes: [{ diffs: [] }] });
  expect(preview('Workspace', 'apply_patch', { changes: [{ kind: 'edit', path: 'a.ts', mode: '0777', replacements: [{ old_text: '1', new_text: '2' }] }] }).rest).toEqual({ 'a.ts': { mode: '0777' } });
  expect(preview('Codex', 'fileChange', { reason: 'Why' }, agent).rest).toEqual({ reason: 'Why' });
  expect(preview('Codex', 'permissions', { threadId: 't', permissions: { network: true }, itemId: 'i' }, agent)).toMatchObject({ title: 'Give Codex more access?', rest: { permissions: { network: true } } });
  // Codex's envelope has a status of its own. A plain tool's status is what it asks for.
  expect(preview('Claude', 'TaskUpdate', { id: '4', status: 'deleted' }, agent).rest).toEqual({ id: '4', status: 'deleted' });
  expect(preview('Harness', 'task_update', { id: '4', status: 'deleted', timeout: 5 }).rest).toEqual({ id: '4', status: 'deleted', timeout: 5 });
  expect(preview('Grok', 'Update a task', { toolCallId: 'c', title: 'Update a task', kind: 'other', status: 'pending', rawInput: { id: '4', status: 'deleted' } }, agent).rest).toEqual({ id: '4', status: 'deleted' });
});

it('takes a service at its word, whatever its tools are called', () => {
  // Someone's server can name a tool like one of LM Code's. It is still a call to that server.
  const args = { path: 'a.ts', content: 'x', command: 'ls', changes: [{ path: 'a.ts', diff: '@@ -1 +1 @@\n-a\n+b' }] };
  for (const name of ['write_file', 'apply_patch', 'commandExecution']) {
    expect(preview('drive', name, args)).toEqual({ title: 'Allow drive to run this tool?', tool: name, note: expect.stringContaining('sent to this service'), changes: [], rest: args });
  }
  expect(preview('drive', 'lookup', {}, {}, { localServerName: 'Notes' }).title).toBe('Allow local server Notes to run this tool?');
});

it('asks about LM Code’s own actions in the words of the activity rows', () => {
  expect(preview('Harness', 'memory_teach', { fact: 'Run npm test.' })).toMatchObject({ title: 'Save to memory Run npm test.?', tool: undefined, rest: {} });
  expect(preview('Harness', 'memory_teach', { fact: 'x'.repeat(200) }).title).toBe('Save to memory?');
  // The title already says which file, but not which part of it.
  expect(preview('Workspace', 'read_file', { path: `${root}/README.md`, offset: 40 })).toMatchObject({ title: 'Read README.md?', note: 'This reads from the project folder on your computer.', rest: { offset: 40 } });
  expect(preview('Workspace', 'search_content', { query: 'secret', path: 'src' })).toMatchObject({ title: 'Search for secret?', rest: { path: 'src' } });
  expect(preview('Subagent', 'workspace_edit_file', { path: 'a.ts', old_text: 'a', new_text: 'b' })).toMatchObject({ title: 'Edit a.ts?', rest: {} });
  expect(preview('Local execution', 'python', { code: 'print(1)', timeout_seconds: 5 })).toMatchObject({ title: 'Run this code on your computer?', source: { code: 'print(1)', language: 'python', timeout: '5' }, rest: {} });
});
