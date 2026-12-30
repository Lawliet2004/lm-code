import { describe, expect, it } from 'vitest';
import { agentCall, agentResult, isBlankResult, readAgentRecord } from './agentCalls';

const root = '/home/me/project';

describe('calls of agents that speak ACP', () => {
  it('reads a sentence and a kind as one of LM Code’s own tools', () => {
    expect(agentCall(`File ${root}/src/a.ts`, { acpKind: 'read', Path: `${root}/src/a.ts`, path: `${root}/src/a.ts`, StartLine: 1, EndLine: 80 }))
      .toEqual({ name: 'read_file', args: { path: `${root}/src/a.ts`, start_line: 1, end_line: 80 } });
    expect(agentCall('"mark element" on Web', { acpKind: 'search', path: null, query: 'mark element' })).toEqual({ name: 'web_search', args: { query: 'mark element' } });
    expect(agentCall('Search NoteList', { acpKind: 'search', query: 'NoteList', path: 'src' })).toEqual({ name: 'search_content', args: { query: 'NoteList', path: 'src' } });
    expect(agentCall('npm test', { acpKind: 'execute', CommandLine: 'npm test', command: 'npm test', WaitMsBeforeAsync: 500, toolSummary: 'Run the tests' }))
      .toEqual({ name: 'run_command', args: { command: 'npm test', description: 'Run the tests' } });
    // Every live call carries the folder. Only a command depends on it.
    expect(agentCall('npm test', { acpKind: 'execute', command: 'npm test', cwd: root })?.args).toEqual({ command: 'npm test', cwd: root });
    expect(agentCall('"q" on Web', { acpKind: 'search', query: 'q', cwd: root })?.args).toEqual({ query: 'q' });
    expect(agentCall('Fetch', { acpKind: 'fetch', url: 'https://example.com' })).toEqual({ name: 'web_fetch', args: { url: 'https://example.com' } });
    expect(agentCall('Run update_steps', { acpKind: 'other', steps: [] })).toEqual({ name: 'update_steps', args: { steps: [] } });
    expect(agentCall('Run manage_task', { acpKind: 'other', Action: 'kill', TaskId: '4' })?.name).toBe('process_stop');
  });

  it('tells a new file from an edit, and keeps the text of both', () => {
    const file = { acpKind: 'edit', Path: 'a.ts', path: 'a.ts' };
    expect(agentCall('File a.ts', { ...file, Content: 'x', Overwrite: false })).toEqual({ name: 'create_file', args: { path: 'a.ts', content: 'x' } });
    expect(agentCall('File a.ts', { ...file, Content: 'x', Overwrite: true })?.name).toBe('write_file');
    expect(agentCall('File a.ts', { ...file, Target: 'a', Replacement: 'b' })).toEqual({ name: 'edit_file', args: { path: 'a.ts', old_text: 'a', new_text: 'b' } });
  });

  it('leaves a call alone when it says too little, or came from elsewhere', () => {
    expect(agentCall('Read src/app.ts', { acpKind: 'other' })).toBeUndefined();
    expect(agentCall('Searching', { acpKind: 'search' })).toBeUndefined();
    expect(agentCall('File ', { acpKind: 'edit', Target: 'a', Replacement: 'b' })).toBeUndefined();
    expect(agentCall('read_file', { path: 'a.ts' })).toBeUndefined();
  });

  it('does not change a call it has already read', () => {
    for (const [name, args] of [
      ['"q" on Web', { acpKind: 'search', query: 'q' }], ['File a.ts', { acpKind: 'edit', path: 'a.ts', Content: 'x', Overwrite: true }],
      ['File a.ts', { acpKind: 'read', path: 'a.ts', StartLine: 2, EndLine: 3 }], ['Run update_steps', { acpKind: 'other', steps: [1] }],
    ] as const) {
      const once = agentCall(name, args)!;
      expect(agentCall(once.name, { ...args, ...once.args })).toEqual(once);
    }
  });
});

describe('results of agents that speak ACP', () => {
  const ran = (stdout: string, more = {}) => agentResult('run_command', {}, { stdout, exitCode: null, durationMs: 9, ...more });

  it('finds the exit code an agent wrote into the output', () => {
    expect(ran('Command exited with code 0.\n\nCommand output:\nok\n')).toEqual({ stdout: 'ok\n', exitCode: 0, durationMs: 9 });
    expect(ran('Command exited with code 2.\n\nCommand output:\nerror TS1\n')).toEqual({ stdout: 'error TS1\n', exitCode: 2, isError: true, durationMs: 9 });
    expect(ran('Duration: 12s\nCommand exited with code 0.\n\nCommand output:\nok')).toMatchObject({ stdout: 'ok', exitCode: 0 });
    expect(ran('Command exited with code 1.\n\nNo output from the command.')).toMatchObject({ stdout: '', exitCode: 1 });
    // What a program prints about itself is output.
    expect(ran('building\nCommand exited with code 3.\n')).toEqual({ stdout: 'building\nCommand exited with code 3.\n', exitCode: null, durationMs: 9 });
  });

  it('marks output the agent shortened', () => {
    expect(ran('The tool\'s output was truncated due to being too long. You can find the full output in a file at file:///tmp/x.\n\n'
      + 'Here is a preview with the middle of the output truncated:\nCommand exited with code 1.\n\nCommand output:\nfirst\n'))
      .toMatchObject({ stdout: 'first\n', exitCode: 1, shortened: true });
  });

  it('gives a file back as a file', () => {
    expect(agentResult('read_file', { path: 'a.ts' }, { stdout: 'Showing lines 3-4 of 90\n3: a\n4: b', exitCode: null, durationMs: 5 }))
      .toEqual({ path: 'a.ts', content: '3: a\n4: b', totalLines: 90, exitCode: null, durationMs: 5 });
    expect(agentResult('read_file', { path: 'a.md' }, { stdout: '# Title\n', exitCode: null })).toMatchObject({ path: 'a.md', content: '# Title\n' });
    // The reason of a failure is not the file.
    expect(agentResult('read_file', { path: 'a.ts' }, { stdout: 'no such file', isError: true })).toEqual({ stdout: 'no such file', isError: true });
  });

  it('knows a result that reports nothing', () => {
    expect(isBlankResult({ durationMs: 5753, exitCode: null, stdout: '' })).toBe(true);
    expect(isBlankResult({ durationMs: 5, exitCode: 0, stdout: '' })).toBe(false);
  });

  it('keeps what the agent called the step', () => {
    const record = { request: { name: 'File a.ts', arguments: { acpKind: 'read', path: 'a.ts' } }, result: { stdout: 'Showing lines 1-1 of 1\n1: x', exitCode: null } };
    expect(readAgentRecord(record)).toEqual({
      request: { name: 'read_file', title: 'File a.ts', arguments: { path: 'a.ts' } }, result: { path: 'a.ts', content: '1: x', totalLines: 1, exitCode: null },
    });
    const own = { request: { name: 'read_file', arguments: { path: 'a.ts' } } };
    expect(readAgentRecord(own)).toBe(own);
  });
});
