import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ActivityRoot } from '../lib/activityRoot';
import type { Message, SessionEvent } from '../lib/types';
import { ActivityTimeline } from './ActivityTimeline';
import { ToolMessage } from './ConversationTurn';

// What Antigravity 1.6 sends, field for field. Its results are text.
const root = '/home/me/orbit';
let seq = 0;
const event = (eventType: string, payload: unknown, toolCallId?: string): SessionEvent => ({ id: `e${++seq}`, conversationId: 'chat', runId: 'run', stepId: 'external_tool',
  seq, eventType, payload, toolCallId, createdAt: seq, ignorable: false });
const call = (id: string, name: string, args: Record<string, unknown>, result?: Record<string, unknown>) => [
  event('tool_call', { callId: id, connector: 'Antigravity', name, arguments: { path: null, query: null, ...args } }, id),
  ...(result ? [event('tool_result', { callId: id, name, decision: 'approved', result: { durationMs: 12, exitCode: null, stdout: '', ...result } }, id)] : []),
];
const read = (id: string, file: string, result?: string) => call(id, `File ${root}/${file}`, { acpKind: 'read', Path: `${root}/${file}`, path: `${root}/${file}`, StartLine: 1, EndLine: 2 }, result === undefined ? undefined : { stdout: result });
const run = (id: string, command: string, stdout?: string) => call(id, command, { acpKind: 'execute', CommandLine: command, command, WaitMsBeforeAsync: 500, toolSummary: 'Check it' }, stdout === undefined ? undefined : { stdout });
const answer: Message = { id: 'answer', conversationId: 'chat', role: 'assistant', status: 'streaming', content: '', reasoning: '', createdAt: 1 };
const show = (events: SessionEvent[], live = true) => render(<ActivityRoot.Provider value={root}>
  <ActivityTimeline messages={[answer]} events={events} generating={live} renderMessage={message => <p>{message.content}</p>} renderTool={message => <ToolMessage message={message} />} />
</ActivityRoot.Provider>);
const rows = () => [...document.querySelectorAll('.activity-row .activity-text')].map(row => row.textContent);

describe('steps of an agent that describes them with sentences', () => {
  it('reads files as one step, by their short names', () => {
    show([...read('a', 'src/a.ts', 'Showing lines 1-2 of 2\n1: a\n2: b'), ...read('b', 'src/b.ts', 'Showing lines 1-2 of 90\n1: c\n2: d')]);
    expect(rows()[0]).toBe('Read 2 filesa.ts, b.ts');
    fireEvent.click(screen.getByRole('button', { name: /^Read 2 files/ }));
    expect(screen.getByLabelText('Read src/a.ts')).toHaveTextContent('2 lines');
    fireEvent.click(screen.getByLabelText('Read src/b.ts (lines 1–2)'));
    const file = screen.getByLabelText(`Contents of ${root}/src/b.ts`);
    expect(file).toHaveTextContent('c d');
    expect(file).not.toHaveTextContent('Showing lines');
  });

  it('shows every search of the web with its question', () => {
    show([...call('a', '"mark element" on Web', { acpKind: 'search', query: 'mark element' }), ...call('b', '"visible focus" on Web', { acpKind: 'search', query: 'visible focus' }, {})]);
    expect(rows()).toEqual(['Searching the web mark element', 'Searched the web visible focus']);
    // It can be opened while it runs, and says so when nothing came back.
    fireEvent.click(screen.getByLabelText('Searching the web mark element'));
    fireEvent.click(screen.getByLabelText('Searched the web visible focus'));
    const [running, finished] = screen.getAllByTestId('command-run-card');
    expect(running).toHaveAttribute('open');
    expect(within(running).getByText('mark element', { selector: 'dd' })).toBeVisible();
    expect(running).not.toHaveTextContent('acpKind');
    expect(finished).toHaveTextContent('Antigravity did not share what this returned.');
    expect(finished).not.toHaveTextContent('durationMs');
  });

  it('marks a command that failed, although only its text says so', () => {
    show([...run('a', 'npm run typecheck', 'Command exited with code 2.\n\nCommand output:\nerror TS2305\n'), ...run('b', 'npm test', 'Command exited with code 0.\n\nCommand output:\n38 passed\n')]);
    expect(screen.getByTestId('status-exit-2')).toHaveTextContent('Exit 2');
    fireEvent.click(screen.getByLabelText('Ran npm test'));
    const output = screen.getByTestId('terminal-viewport');
    expect(output).toHaveTextContent('38 passed');
    expect(output).not.toHaveTextContent('Command exited');
  });

  it('does not call a search that found nothing a failure', () => {
    show(run('a', `grep -rn 'missing' src/`, 'Command exited with code 1.\n\nNo output from the command.'));
    expect(rows()).toContain('Searched for missing');
    expect(screen.queryByTestId('status-failed')).toBeNull();
  });

  it('opens a running command to its prompt, ready for output', () => {
    show(run('a', 'npm test'));
    fireEvent.click(screen.getByLabelText('Running npm test'));
    expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('$npm testWaiting for output');
  });

  it('opens a running edit to the change it asks for', () => {
    show(call('a', `File ${root}/src/a.ts`, { acpKind: 'edit', Path: `${root}/src/a.ts`, path: `${root}/src/a.ts`, Target: 'const a = 1;', Replacement: 'const a = 2;' }));
    fireEvent.click(screen.getByLabelText('Editing src/a.ts'));
    const change = screen.getByTestId('change-viewport');
    expect(change).toHaveTextContent('const a = 1;');
    expect(change).toHaveTextContent('const a = 2;');
  });

  it('gives plan updates no row, and the other tools readable names', () => {
    show([...call('a', 'Run update_steps', { acpKind: 'other', steps: [{ title: 'Find it', status: 'in_progress' }] }, {}), ...call('b', 'Run manage_task', { acpKind: 'other', Action: 'status', TaskId: '3' }, {})]);
    expect(rows()).toEqual(['Read process output']);
  });

  it('keeps an opened step open from its request to its result', () => {
    const before = run('a', 'npm test');
    const { rerender } = show(before);
    fireEvent.click(screen.getByLabelText('Running npm test'));
    const card = screen.getByTestId('command-run-card');
    const after = [...before, event('tool_result', { callId: 'a', name: 'npm test', decision: 'approved', result: { durationMs: 12, exitCode: null, stdout: 'Command exited with code 0.\n\nCommand output:\nok\n' } }, 'a')];
    rerender(<ActivityRoot.Provider value={root}>
      <ActivityTimeline messages={[answer]} events={after} generating renderMessage={message => <p>{message.content}</p>} renderTool={message => <ToolMessage message={message} />} />
    </ActivityRoot.Provider>);
    expect(screen.getByTestId('command-run-card')).toBe(card);
    expect(card).toHaveAttribute('open');
    expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('ok');
  });
});
