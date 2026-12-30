import { act, render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ActivityTimeline, activityTools } from './ActivityTimeline';
import { ToolMessage } from './ConversationTurn';
import { textBefore } from '../lib/messageStream';
import { toolOperationId } from '../lib/toolActivity';
import { toolOutput } from '../lib/toolOutput';
import type { Message, SessionEvent } from '../lib/types';
const event = (seq: number, eventType: string, payload: unknown, toolCallId?: string, runId = 'run'): SessionEvent => ({ id: String(seq), conversationId: 'chat', runId, seq, eventType, payload, toolCallId, createdAt: seq, ignorable: false });
const assistant = (status: Message['status'] = 'complete'): Message => ({ id: 'answer', conversationId: 'chat', role: 'assistant', status, content: 'Answer first.', reasoning: 'Private thought.', createdAt: 1 });
const props = { renderMessage: (m: Message) => <p>{m.content}</p>, renderTool: (m: Message) => <p>{JSON.parse(m.content).request.name}</p> };
/** The rows people see, for tests about wording and about one row staying put. */
const real = { ...props, renderTool: (m: Message) => <ToolMessage message={m} /> };
it('attaches a running shell handle to its call before the tool returns', () => {
  const first = event(1, 'tool_call', { name: 'shell_run' }, 'shell');
  const other = event(2, 'tool_call', { name: 'shell_run' }, 'shell', 'different-run');
  const started = event(3, 'process_started', { processId: 'proc-owned' }, 'shell');
  const [live, separate] = activityTools([first, other, started], []);
  expect(JSON.parse(live.content).result.data).toEqual({ processId: 'proc-owned', processState: 'running' });
  expect(JSON.parse(separate.content).result).toEqual({});
  const settled = event(4, 'tool_result', { name: 'shell_run', result: { data: { processState: 'timed_out' } } }, 'shell');
  expect(JSON.parse(activityTools([first, started, settled], [])[0].content).result.data.processState).toBe('timed_out');
});
it('puts collapsed reasoning and activity before the final answer', () => {
  const { container } = render(<ActivityTimeline {...props} messages={[assistant()]} events={[event(1, 'tool_call', { name: 'web_search' }, 's'), event(2, 'tool_result', { name: 'web_search', result: {} }, 's')]} />);
  expect(container.textContent).toMatch(/Thought.*web_search.*Answer first/s);
  expect(screen.getByTestId('turn-reasoning')).not.toHaveAttribute('open');
  expect(screen.getByText('web_search').closest('.activity-summary')).toBeNull();
});
it('keeps one reasoning disclosure mounted across streaming and completed replay', () => {
  const view = render(<ActivityTimeline {...props} messages={[assistant('streaming')]} events={[]} />);
  const disclosure = screen.getByTestId('turn-reasoning');
  fireEvent.click(screen.getByText('Thought'));
  view.rerender(<ActivityTimeline {...props} messages={[assistant()]} events={[event(1, 'reasoning', { text: 'Private thought.', durationMs: 1234 })]} />);
  expect(screen.getByTestId('turn-reasoning')).toBe(disclosure);
  expect(screen.getByText('Thought for 1s')).toBeInTheDocument();
});
it('respects the reasoning disclosure while streaming and after completion', () => {
  const message = { ...assistant('streaming'), content: '', reasoning: 'First thought' };
  const view = render(<ActivityTimeline {...props} messages={[message]} events={[]} generating />);
  const disclosure = screen.getByTestId('turn-reasoning');
  expect(disclosure).not.toHaveAttribute('open');
  fireEvent.click(screen.getByLabelText('Thinking'));
  expect(disclosure).toHaveAttribute('open');
  view.rerender(<ActivityTimeline {...props} messages={[{ ...message, reasoning: 'First thought and more' }]} events={[]} generating />);
  expect(disclosure).toHaveAttribute('open');
  view.rerender(<ActivityTimeline {...props} messages={[{ ...message, status: 'complete', content: 'Answer' }]} events={[]} />);
  expect(disclosure).toHaveAttribute('open');
});
it('preserves reasoning from each assistant message without duplicating journal replay', () => {
  const first = { ...assistant(), id: 'first', reasoning: 'First investigation' };
  const second = { ...assistant(), id: 'second', reasoning: 'Second investigation' };
  render(<ActivityTimeline {...props} messages={[first, second]} events={[event(1, 'reasoning', { text: 'First investigation' })]} />);
  fireEvent.click(screen.getByText('Thought'));
  fireEvent.click(screen.getByText('Thought'));
  expect(screen.getByText('First investigation')).toBeInTheDocument();
  expect(screen.getByText('Second investigation')).toBeInTheDocument();
});
it('does not fabricate durations or replay per-round text', () => {
  const { container } = render(<ActivityTimeline {...props} messages={[assistant()]} events={[event(1, 'reasoning', { text: 'Thought' }), event(2, 'model_response', { content: 'Earlier commentary' })]} />);
  expect(container.textContent).not.toMatch(/8s|Thought for|Earlier commentary/);
  expect(screen.getAllByText('Answer first.')).toHaveLength(1);
});
it('keeps pending approvals and errors outside collapsed activity', () => {
  render(<ActivityTimeline {...props} messages={[assistant('streaming')]} events={[event(1, 'tool_call', { name: 'execute_command' }, 'c')]} />);
  expect(screen.getByText('execute_command').closest('details')).toBeNull();
});

it('uses live and replayed approval items for only the matching tool call', () => {
  const call = { ...event(1, 'tool_call', { name: 'workspace_edit_file', arguments: { path: 'app.ts' } }, 'same'), stepId: 'step-a' };
  const other = { ...event(2, 'tool_call', { name: 'workspace_read_file', arguments: { path: 'other.ts' } }, 'same'), stepId: 'step-b' };
  const pending = { ...event(3, 'item.started', { item: { id: 'approval', runId: 'run', round: 0, kind: 'approval', status: 'awaiting', startedAt: 3, payload: { callId: 'same', stepId: 'step-a', name: 'workspace_edit_file' } } }), stepId: 'step-a' };
  const update = event(4, 'item.updated', { itemId: 'approval', payload: { decision: 'denied' } });
  const complete = event(5, 'item.completed', { itemId: 'approval', status: 'completed', endedAt: 5 });
  const result = { ...event(6, 'tool_result', { name: 'workspace_edit_file', decision: 'denied', result: { isError: true } }, 'same'), stepId: 'step-a' };
  const live = activityTools([call, other, pending], []);
  expect(live).toHaveLength(2);
  expect(JSON.parse(live[0].content).request.decision).toBe('pending');
  expect(JSON.parse(live[1].content).request.decision).toBeUndefined();
  const replayed = activityTools([result, complete, update, pending, other, call], []);
  expect(JSON.parse(replayed[0].content).request.decision).toBe('denied');
  expect(replayed[0].status).toBe('complete');
  expect(replayed[1].status).toBe('streaming');
});

it('does not keep a stale approval pending after the turn ended', () => {
  const call = event(1, 'tool_call', { name: 'workspace_edit_file' }, 'edit');
  const pending = event(2, 'item.started', { item: { id: 'approval', runId: 'run', round: 0, kind: 'approval', status: 'awaiting', startedAt: 2, payload: { callId: 'edit', stepId: null } } });
  const ended = event(3, 'turn_end', {});
  const [tool] = activityTools([call, pending, ended], []);
  expect(tool.status).toBe('interrupted');
  expect(JSON.parse(tool.content).request.decision).toBeUndefined();
  const [orphaned] = activityTools([call, pending], [], undefined, false);
  expect(orphaned.status).toBe('interrupted');
  const cancelled = event(3, 'item.completed', { itemId: 'approval', status: 'interrupted', endedAt: 3 });
  const [cancelledTool] = activityTools([call, pending, cancelled], []);
  expect(cancelledTool.status).toBe('interrupted');
});
it('retains message-only history and filters plan updates', () => {
  const tool = (name: string): Message => ({ ...assistant(), id: name, role: 'tool', content: JSON.stringify({ request: { name }, result: {} }) });
  const result = activityTools([], [tool('todo_write'), tool('view_file')]);
  expect(result.map(m => m.id)).toEqual(['view_file']);
});
it('joins by run and tool id without crossing repeated tool ids', () => {
  const tools = activityTools([event(1, 'tool_call', { name: 'one' }, 'same'), event(2, 'tool_call', { name: 'two' }, 'same', 'other'), event(3, 'tool_result', { name: 'two', result: { value: 2 } }, 'same', 'other')], []);
  expect(tools[0].status).toBe('streaming');
  expect(JSON.parse(tools[1].content).result.value).toBe(2);
});

it('interleaves recorded commentary and tool groups without repeating the cumulative answer', () => {
  const message = { ...assistant(), content: 'I will inspect it.Confirmed the cause.Fixed it.', reasoning: '' };
  const events = [
    event(1, 'model_response', { content: 'I will inspect it.', final: false }),
    event(2, 'tool_call', { name: 'read_file', arguments: { path: 'app.ts' } }, 'read'),
    event(3, 'tool_result', { name: 'read_file', result: {} }, 'read'),
    event(4, 'model_response', { content: 'Confirmed the cause.', final: false }),
    event(5, 'tool_call', { name: 'edit_file', arguments: { path: 'app.ts' } }, 'edit'),
    event(6, 'tool_result', { name: 'edit_file', result: {} }, 'edit'),
    event(7, 'model_response', { content: 'Fixed it.', final: true }),
  ];
  const { container } = render(<ActivityTimeline {...props} messages={[message]} events={events} />);
  expect(container.textContent).toMatch(/I will inspect it.*read_file.*Confirmed the cause.*edit_file.*Fixed it/s);
  expect(screen.getAllByText('I will inspect it.')).toHaveLength(1);
  expect(screen.getAllByText('Confirmed the cause.')).toHaveLength(1);
  expect(screen.getAllByText('Fixed it.')).toHaveLength(1);
});

it('interleaves recorded reasoning rounds with the actions they precede', () => {
  const message = { ...assistant(), content: 'Inspecting.Fixed.', reasoning: 'First thought.Second thought.' };
  const events = [
    event(1, 'reasoning', { text: 'First thought.', durationMs: 1200 }),
    event(2, 'model_response', { content: 'Inspecting.', final: false }),
    event(3, 'tool_call', { name: 'read_file', arguments: { path: 'app.ts' } }, 'read'),
    event(4, 'tool_result', { name: 'read_file', result: {} }, 'read'),
    event(5, 'reasoning', { text: 'Second thought.', durationMs: 2300 }),
    event(6, 'model_response', { content: 'Fixed.', final: true }),
  ];
  const { container } = render(<ActivityTimeline {...props} messages={[message]} events={events} />);
  for (const disclosure of screen.getAllByTestId('turn-reasoning')) fireEvent.click(disclosure.querySelector('summary')!);
  expect(container.textContent).toMatch(/Thought for 1s.*First thought.*Inspecting.*read_file.*Thought for 2s.*Second thought.*Fixed/s);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(2);
});

it('renders typed live reasoning in order and uses the same result on replay', () => {
  const message = { ...assistant('streaming'), content: 'Inspecting.', reasoning: 'First thought.' };
  const started = event(1, 'item.started', { item: { id: 'thought', runId: 'run', round: 0, kind: 'reasoning', status: 'running', startedAt: 10, payload: {} } });
  const delta = event(2, 'item.delta', { itemId: 'thought', delta: { text: 'First thought.' } });
  const done = event(3, 'item.completed', { itemId: 'thought', status: 'completed', endedAt: 1210, durationMs: 1200 });
  const tool = event(4, 'tool_call', { name: 'read_file' }, 'read');
  const view = render(<ActivityTimeline {...props} messages={[message]} events={[started, delta]} generating />);
  const disclosure = screen.getByTestId('turn-reasoning');
  view.rerender(<ActivityTimeline {...props} messages={[{ ...message, status: 'complete' }]} events={[tool, done, delta, started, delta]} />);
  expect(screen.getByTestId('turn-reasoning')).toBe(disclosure);
  fireEvent.click(disclosure.querySelector('summary')!);
  expect(view.container.textContent).toMatch(/Thought for 1s.*First thought.*read_file.*Inspecting/s);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
});

it('uses complete legacy reasoning when a typed journal item never finished', () => {
  const message = { ...assistant(), reasoning: 'A complete thought.' };
  const started = event(1, 'item.started', { item: { id: 'thought', runId: 'run', round: 0, kind: 'reasoning', status: 'running', startedAt: 10, payload: {} } });
  const delta = event(2, 'item.delta', { itemId: 'thought', delta: { text: 'A partial' } });
  const legacy = event(3, 'reasoning', { text: 'A complete thought.', durationMs: 400 });
  render(<ActivityTimeline {...props} messages={[message]} events={[started, delta, legacy]} />);
  expect(screen.getByText('Thought briefly')).toBeInTheDocument();
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
  expect(screen.queryByText('A partial')).not.toBeInTheDocument();
});

it('keeps one row from the first words of a call to its result', () => {
  const message = { ...assistant('streaming'), content: '', reasoning: '' };
  const draft = (seq: number, args: object) => event(seq, seq === 1 ? 'item.started' : 'item.updated', seq === 1
    ? { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'workspace_edit_file', callId: 'call', arguments: args } } }
    : { itemId: 'draft', payload: { name: 'workspace_edit_file', callId: 'call', arguments: args } });
  const events = [
    draft(1, {}),
    draft(2, { path: 'src/App.tsx' }),
    // The request is complete before the journal knows about the call.
    event(3, 'item.completed', { itemId: 'draft', status: 'completed', endedAt: 4 }),
    event(4, 'tool_call', { name: 'workspace_edit_file', arguments: { path: 'src/App.tsx' } }, 'call'),
    event(5, 'tool_result', { name: 'edit_file', result: { data: { path: 'src/App.tsx', diff: '@@ -1 +1,2 @@\n-old\n+new\n+line' } } }, 'call'),
  ];
  const show = (count: number, generating = true) => <ActivityTimeline {...real} messages={[message]} events={events.slice(0, count)} generating={generating} />;
  const view = render(show(1));
  const row = screen.getByTestId('command-run-card');
  const labels = [1, 2, 3, 4, 5].map(count => {
    view.rerender(show(count));
    expect(screen.getAllByTestId('command-run-card')).toEqual([row]);
    return row.querySelector('summary')!.getAttribute('aria-label');
  });
  expect(labels).toEqual(['Editing a file', 'Editing src/App.tsx', 'Editing src/App.tsx', 'Editing src/App.tsx', 'Edited src/App.tsx']);
  expect(row).toHaveTextContent('+2−1');
});

it('counts the lines of a file while it is being written, and opens to them', async () => {
  const message = { ...assistant('streaming'), content: '', reasoning: '' };
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'write_file', arguments: { path: 'src/new.ts' } } } });
  const update = event(2, 'item.updated', { itemId: 'draft', payload: { name: 'write_file', arguments: { path: 'src/new.ts' }, lines: 1240 } });
  const end = event(3, 'item.completed', { itemId: 'draft', status: 'interrupted', endedAt: 4 });
  const { container, rerender } = render(<ActivityTimeline {...real} messages={[message]} events={[start, update]} generating />);
  expect(screen.getByLabelText('Writing src/new.ts')).toBeInTheDocument();
  expect(container.querySelector('.activity-lines')).toHaveTextContent(`${(1240).toLocaleString()} lines`);
  fireEvent.click(screen.getByLabelText('Writing src/new.ts'));
  expect(screen.getByText('The model is writing this step.')).toBeVisible();
  act(() => toolOutput.append('chat', 'draft', 'written', 'export const a = 1;\n'));
  expect(await screen.findByTestId('change-viewport')).toHaveTextContent('export const a = 1;');
  rerender(<ActivityTimeline {...real} messages={[message]} events={[start, update, end]} />);
  expect(container.querySelector('.activity-lines')).toBeNull();
});

it('keeps a sentence above the call it introduced while neither is recorded yet', () => {
  const answer = (content: string) => [{ ...assistant('streaming'), content, reasoning: '' }];
  const sentence = 'I will read it first.';
  const live = (status: Message['status']): Message => ({ ...assistant(), id: toolOperationId('call', 'run', 'step'), role: 'tool', status, reasoning: '', createdAt: 5,
    content: JSON.stringify({ request: { name: 'read_file', callId: 'call', runId: 'run', stepId: 'step', arguments: { path: 'a.ts' } }, result: {} }) });
  textBefore.set(live('streaming').id, sentence.length);
  const view = render(<ActivityTimeline {...props} messages={answer(sentence)} events={[]} generating />);
  const order = () => view.container.textContent;
  expect(order()).toBe(sentence);
  view.rerender(<ActivityTimeline {...props} messages={[...answer(sentence), live('streaming')]} events={[]} generating />);
  expect(order()).toBe(`${sentence}read_file`);
  // What the model says next belongs after the call, even before the journal catches up.
  view.rerender(<ActivityTimeline {...props} messages={[...answer(`${sentence} It is fine.`), live('complete')]} events={[]} generating />);
  expect(order()).toBe(`${sentence}read_fileIt is fine.`);
  const recorded = [event(1, 'model_response', { content: sentence, final: false }),
    { ...event(2, 'tool_call', { name: 'read_file', arguments: { path: 'a.ts' } }, 'call'), stepId: 'step' }];
  view.rerender(<ActivityTimeline {...props} messages={[...answer(`${sentence} It is fine.`), live('complete')]} events={recorded} generating />);
  expect(order()).toBe(`${sentence}read_fileIt is fine.`);
});

it('does not rerender finished steps or notes while the answer streams', () => {
  const events = [
    event(1, 'model_response', { content: 'Looking at the files now.', final: false }),
    event(2, 'tool_call', { name: 'read_file', arguments: { path: 'a.ts' } }, 'a'), event(3, 'tool_result', { result: {} }, 'a'),
    event(4, 'tool_call', { name: 'edit_file', arguments: { path: 'b.ts' } }, 'b'), event(5, 'tool_result', { result: {} }, 'b'),
  ];
  const renderTool = vi.fn((m: Message) => <p>{m.id}</p>);
  const notes = new Set<Message>();
  const renderMessage = (m: Message, variant?: string) => { if (variant) notes.add(m); return <p>{m.content}</p>; };
  const answer = (text: string) => [{ ...assistant('streaming'), reasoning: '', content: `Looking at the files now.\n\n${text}` }];
  const view = render(<ActivityTimeline events={events} messages={answer('One')} generating renderTool={renderTool} renderMessage={renderMessage} />);
  const calls = renderTool.mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  for (const text of ['One two', 'One two three']) {
    view.rerender(<ActivityTimeline events={events} messages={answer(text)} generating renderTool={renderTool} renderMessage={renderMessage} />);
  }
  expect(renderTool).toHaveBeenCalledTimes(calls);
  expect(notes.size).toBe(1);
});

it('does not imply an incomplete tool request executed', () => {
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } } } });
  const end = event(2, 'item.completed', { itemId: 'draft', status: 'interrupted', endedAt: 3 });
  render(<ActivityTimeline {...real} messages={[{ ...assistant(), reasoning: '' }]} events={[start, end]} />);
  expect(screen.getByLabelText('Edit app.ts')).toHaveTextContent('Not run');
  expect(screen.queryByLabelText('Edited app.ts')).toBeNull();
});

it('keeps an interrupted draft before a later tool call even without reasoning', () => {
  const message = { ...assistant(), reasoning: '' };
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } } } });
  const end = event(2, 'item.completed', { itemId: 'draft', status: 'interrupted', endedAt: 3 });
  const call = event(3, 'tool_call', { name: 'read_file' }, 'read');
  const result = event(4, 'tool_result', { name: 'read_file', result: {} }, 'read');
  const { container } = render(<ActivityTimeline {...real} messages={[message]} events={[start, end, call, result]} />);
  expect(container.textContent).toMatch(/Edit app\.ts.*Not run.*Read.*Answer first/s);
});

it('does not group exploration across an unfinished tool request', () => {
  const message = { ...assistant('streaming'), reasoning: '' };
  const draft = event(3, 'item.started', { item: { id: 'draft', runId: 'run', round: 1, kind: 'tool', status: 'running', startedAt: 3, payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } } } });
  const events = [event(1, 'tool_call', { name: 'read_first', arguments: { path: 'a.ts' } }, 'first'),
    event(2, 'tool_result', { name: 'read_first', result: {} }, 'first'), draft,
    event(4, 'tool_call', { name: 'read_second', arguments: { path: 'b.ts' } }, 'second'),
    event(5, 'tool_result', { name: 'read_second', result: {} }, 'second')];
  const { container } = render(<ActivityTimeline {...props} messages={[message]} events={events} generating />);
  expect(container.textContent).toMatch(/read_first.*workspace_edit_file.*read_second/s);
  expect(container.querySelector('.activity-batch-toggle')).toBeNull();
});

it('preserves unrecorded live thought and falls back when journal text conflicts', () => {
  const message = { ...assistant('streaming'), content: 'Inspecting.', reasoning: 'First thought.Second thought.' };
  const events = [event(1, 'reasoning', { text: 'First thought.' }), event(2, 'tool_call', { name: 'read_file' }, 'read')];
  const view = render(<ActivityTimeline {...props} messages={[message]} events={events} generating />);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(2);
  view.rerender(<ActivityTimeline {...props} messages={[message]} events={[event(1, 'reasoning', { text: 'Different thought.' })]} generating />);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
  fireEvent.click(screen.getByText('Thought'));
  expect(screen.getByText('First thought.Second thought.')).toBeInTheDocument();
  expect(screen.queryByText('Different thought.')).not.toBeInTheDocument();
});

it('preserves the complete answer when journal commentary does not match', () => {
  render(<ActivityTimeline {...props} messages={[assistant()]} events={[event(1, 'model_response', { content: 'Stale commentary', final: false })]} />);
  expect(screen.getAllByText('Answer first.')).toHaveLength(1);
  expect(screen.queryByText('Stale commentary')).not.toBeInTheDocument();
});

it('keeps envelope failures visible outside the collapsed group', () => {
  const tool: Message = { ...assistant(), role: 'tool', content: JSON.stringify({ request: { name: 'execute_command' }, result: { status: 'failure' } }) };
  render(<ActivityTimeline {...props} messages={[tool]} events={[]} />);
  expect(screen.getByText('execute_command').closest('details')).toBeNull();
});

it('folds only adjacent successes around errors and approvals and keeps their original order', () => {
  const tool = (id: string, name: string, status: Message['status'] = 'complete', decision = 'allowed'): Message => ({ ...assistant(status), id, role: 'tool', content: JSON.stringify({ request: { name, arguments: { path: `${id}.ts` }, decision }, result: {} }) });
  const tools = [tool('r1', 'read_file'), tool('r2', 'read_file'), tool('bad', 'search', 'error'), tool('r3', 'read_file'), tool('edit', 'edit_file'), tool('pending', 'execute_command', 'streaming', 'pending'), tool('r4', 'read_file'), tool('r5', 'read_file')];
  const { container } = render(<ActivityTimeline events={[]} messages={tools} {...props} renderTool={m => <p data-tool={m.id}>{m.id}</p>} />);
  expect(screen.getByText('bad')).toBeVisible();
  expect(screen.getByText('pending')).toBeVisible();
  const groups = screen.getAllByRole('button');
  expect(groups.map(group => group.textContent)).toEqual(['Read 2 filesr1.ts, r2.ts', 'Read 2 filesr4.ts, r5.ts']);
  for (const group of groups) {
    expect(group).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
  }
  expect([...container.querySelectorAll('[data-tool]')].map(row => row.getAttribute('data-tool'))).toEqual(tools.map(tool => tool.id));
  for (const tool of tools) expect(screen.getByText(tool.id)).toBeVisible();
});

it('deduplicates journal deliveries and orders calls by sequence', () => {
  const first = event(1, 'tool_call', { name: 'read_file' }, 'first');
  const second = event(2, 'tool_call', { name: 'edit_file' }, 'second');
  expect(activityTools([second, first, first, event(3, 'tool_result', { result: {} }, 'first')], []).map(tool => JSON.parse(tool.content).request.name)).toEqual(['read_file', 'edit_file']);
});

it('does not turn a recorded tool call into a fabricated approval', () => {
  const [tool] = activityTools([event(1, 'tool_call', { name: 'read_file' }, 'call')], []);
  expect(tool.status).toBe('streaming');
  expect(JSON.parse(tool.content).request.decision).toBeUndefined();
  expect(tool.conversationId).toBe('chat');
});

it('keeps replay row identity and never attaches a later result to a reused call ID', () => {
  const events = [event(1, 'tool_call', { name: 'read_file' }, 'same', 'one'), event(2, 'tool_result', { result: { value: 'old' } }, 'same', 'one'), event(3, 'tool_call', { name: 'read_file' }, 'same', 'two'), event(4, 'tool_result', { result: { value: 'new' } }, 'same', 'two')];
  const persisted: Message = { ...assistant(), id: 'tool-same', role: 'tool', createdAt: 4, content: JSON.stringify({ request: { name: 'read_file', callId: 'same', runId: 'two' }, result: { value: 'new' } }) };
  const first = activityTools(events, [persisted]);
  const second = activityTools(events, [persisted, assistant('streaming')]);
  expect(JSON.parse(first[0].content).result.value).toBe('old');
  expect(first[1]).toBe(persisted); expect(second[0]).toBe(first[0]);
});

it('keeps a single external tool row and recovers rich journal details after log streaming finishes', () => {
  const shape = { stepId: 'external_tool', toolCallId: 'native-1' };
  const request = { name: 'fileChange', connector: 'Codex', arguments: { path: 'index.ts' } };
  const changes = [{ path: 'index.ts', kind: { type: 'add' }, diff: '@@ -0,0 +1 @@\n+const ok = true;' }];
  const call = { ...event(1, 'tool_call', request), ...shape };
  const settled = { ...event(2, 'tool_result', { result: { changes } }), ...shape };
  const transient: Message = { ...assistant(), role: 'tool', id: 'temp', content: JSON.stringify({
    request: { ...request, stepId: shape.stepId, runId: 'run', callId: shape.toolCallId }, result: { stdout: '' },
  }) };
  const tools = activityTools([call, settled], [transient]);
  expect(tools).toHaveLength(1);
  expect(JSON.parse(tools[0].content).result.changes).toEqual(changes);
});

it('never folds running processes, nonzero exits, denied actions or generated files into a success', () => {
  const rows: Message[] = [
    { data: { processId: 'process', processState: 'running' } },
    { data: { process: { state: 'exited', exitCode: 3 } } },
    { isError: true },
    { status: 'denied' },
    { status: 'partial', error: null },
    { artifacts: [{ path: 'result.txt' }] },
    { _artifactId: 'saved' },
  ].map((result, i) => ({ ...assistant(), id: String(i), role: 'tool', content: JSON.stringify({ request: { name: 'shell_run' }, result }) }));
  const { container } = render(<ActivityTimeline events={[]} messages={rows} {...props} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(container.querySelectorAll('.activity-steps > p')).toHaveLength(rows.length);
});

it('retires an orphaned journal action after the active session ends', () => {
  const call = event(1, 'tool_call', { name: 'shell_run' }, 'cmd');
  const view = render(<ActivityTimeline events={[call]} messages={[]} {...props} generating renderTool={m => <p>{m.status}</p>} />);
  expect(screen.getByText('streaming')).toBeVisible();
  view.rerender(<ActivityTimeline events={[call]} messages={[]} {...props} renderTool={m => <p>{m.status}</p>} />);
  expect(screen.getByText('interrupted')).toBeVisible();
});

it('grows a group in place while the run goes on', () => {
  const read = (seq: number, id: string) => [event(seq, 'tool_call', { name: 'read_file', arguments: { path: `${id}.ts` } }, id), event(seq + 1, 'tool_result', { result: {} }, id)];
  const events = [...read(1, 'a'), ...read(3, 'b'),
    event(5, 'item.started', { item: { kind: 'tool', id: 'next', round: 1, runId: 'run', status: 'running', startedAt: 5, payload: { name: 'read_file', callId: 'c', arguments: { path: 'c.ts' } } } }),
    ...read(6, 'c'),
    event(8, 'tool_call', { name: 'shell_run', arguments: { command: 'npm test' } }, 'cmd'), event(9, 'tool_result', { result: { exitCode: 0 } }, 'cmd')];
  const view = render(<ActivityTimeline {...props} messages={[]} events={events.slice(0, 4)} generating />);
  const group = screen.getByRole('button');
  const labels = [4, 5, 6, 7, 8, 9].map(count => {
    view.rerender(<ActivityTimeline {...props} messages={[]} events={events.slice(0, count)} generating />);
    expect(screen.getAllByRole('button')).toEqual([group]);
    return group.querySelector('.activity-verb')!.textContent;
  });
  expect(labels).toEqual(['Read 2 files', 'Reading 3 files', 'Reading 3 files', 'Read 3 files', 'Read 3 files', 'Read 3 files']);
  expect(group).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('shell_run')).toBeVisible();
});

it('folds historical process starts and compactions under a completed timer', () => {
  const events = [
    event(1, 'tool_call', { name: 'shell_run' }, 'shell'),
    event(2, 'tool_result', { result: { data: { processId: 'proc', processState: 'running' } } }, 'shell'),
    event(3, 'compaction', { artifact: 'first' }),
    event(4, 'compaction', { artifact: 'second' }),
  ];
  render(<ActivityTimeline {...props} completed collapseWork workLabel="Worked for 25m" messages={[assistant()]} events={events} />);
  expect(screen.getByText('Answer first.')).toBeVisible();
  expect(screen.queryByText(/Context compacted/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Worked for 25m · 1 step' }));
  expect(screen.getByText('Context compacted ×2')).toBeVisible();
  expect(screen.getByText('shell_run')).toBeVisible();
});

const step = (index: number, name: string, extra: Partial<Message> = {}, request = {}, result = {}): Message => ({
  ...assistant(), id: 'row-' + index, role: 'tool', reasoning: '',
  content: JSON.stringify({ request: { name, arguments: { path: `${index}.ts`, command: name === 'shell_run' ? `run ${index}` : undefined }, ...request }, result }), ...extra,
});

it('bounds mixed live work, pages its history, and leaves the answer untouched', () => {
  const tools = Array.from({ length: 102 }, (_, index) => step(index, ['read_file', 'edit_file', 'search_content', 'shell_run'][index % 4]));
  const renderTool = (tool: Message) => <p data-tool={tool.id}>{tool.id}</p>;
  const rows = () => [...view.container.querySelectorAll('[data-tool]')].map(row => row.getAttribute('data-tool'));
  const view = render(<ActivityTimeline {...props} renderTool={renderTool} messages={tools} events={[]} collapseWork generating />);
  expect(rows()).toEqual([96, 97, 98, 99, 100, 101].map(index => 'row-' + index));
  const history = screen.getByRole('button', { name: 'Read 24 files, ran 24 searches, edited 24 files, ran 24 commands' });
  fireEvent.click(history);
  expect(rows()).toHaveLength(26);
  fireEvent.click(screen.getByText('Show 20 more'));
  expect(screen.getByText('row-39')).toBeVisible();
  fireEvent.click(history);
  view.rerender(<ActivityTimeline {...props} renderTool={renderTool} messages={[...tools, assistant()]} events={[]} collapseWork workLabel="Worked for 25m" />);
  expect(screen.getByText('Answer first.')).toBeVisible();
  const work = screen.getByRole('button', { name: 'Worked for 25m · 102 steps' });
  expect(work).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(work);
  expect(screen.getByText('row-101')).toBeVisible();
});

it('folds the oldest row as each new one arrives, and never one that needs attention or was opened', () => {
  const tools = [
    step(0, 'shell_run'), step(1, 'shell_run', {}, {}, { isError: true }), step(2, 'shell_run'), step(3, 'shell_run'),
    ...[4, 5, 6, 7, 8].map(index => step(index, 'shell_run')), step(9, 'shell_run', { status: 'streaming' }, { decision: 'pending' }),
  ];
  const renderTool = (tool: Message) => <details data-tool={tool.id}><summary>{tool.id}</summary></details>;
  const show = (count: number) => <ActivityTimeline {...props} renderTool={renderTool} messages={tools.slice(0, count)} events={[]} collapseWork generating />;
  const view = render(show(6));
  const rows = () => [...view.container.querySelectorAll('[data-tool], .activity-history > button')].map(row => row.getAttribute('data-tool')?.replace('row-', '') ?? row.textContent);
  expect(rows()).toEqual(['0', '1', '2', '3', '4', '5']);
  view.rerender(show(7));
  expect(rows()).toEqual(['Ran 1 command', '1', '2', '3', '4', '5', '6']);
  fireEvent.click(screen.getByText('row-3'));
  view.rerender(show(10));
  expect(rows()).toEqual(['Ran 1 command', '1', 'Ran 1 command', '3', '4', '5', '6', '7', '8', '9']);
});

it('separates progress notes from the answer when a long turn loaded without its start', () => {
  const note = 'I am checking the remaining call sites now.';
  const content = `First note from an unloaded page.${note}The final answer.`;
  render(<ActivityTimeline {...props} collapseWork messages={[{ ...assistant(), content, reasoning: '' }]} events={[
    event(900, 'model_response', { content: note, final: false }),
    event(901, 'tool_call', { name: 'read_file' }, 'late'),
    event(902, 'tool_result', { result: {} }, 'late'),
  ]} />);
  expect(screen.getByText('The final answer.')).toBeVisible();
  expect(screen.queryByText(/First note/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
  expect(screen.getByText('First note from an unloaded page.')).toBeVisible();
  expect(screen.getByText(note)).toBeVisible();
});

it('reveals a search hit inside collapsed long activity and keeps it accessible', () => {
  const tools: Message[] = Array.from({ length: 40 }, (_, i) => ({
    ...assistant(), id: 'tool-' + i, role: 'tool', reasoning: '',
    content: JSON.stringify({ request: { name: 'read_file', arguments: { path: i + '.ts' } }, result: {} }),
  }));
  const timeline = (searchHit?: string) => <ActivityTimeline {...props} renderTool={m => <span>{m.id}</span>}
    messages={[...tools, assistant()]} events={[]} collapseWork searchHit={searchHit} />;
  const view = render(timeline());
  expect(screen.queryByText('tool-32')).toBeNull();
  view.rerender(timeline('tool-32'));
  expect(screen.getByText('tool-32')).toBeVisible();
  view.rerender(timeline());
  expect(screen.getByText('tool-32')).toBeVisible();
});

it('folds away an answer the run took back, and shows new text at once', () => {
  vi.useFakeTimers();
  try {
    const answer = (content: string): Message => ({ id: 'a', conversationId: 'c', role: 'assistant', content, reasoning: '', status: 'streaming', createdAt: 0 });
    const show = (content: string, generating = true) => <ActivityTimeline collapseWork generating={generating} events={[]} messages={[answer(content)]}
      renderMessage={message => <p data-testid="answer">{message.content}</p>} renderTool={() => null} />;
    const view = render(show('All done.'));
    const text = () => screen.getByTestId('answer').textContent;
    const folding = () => view.container.querySelector('.turn-answer')!.hasAttribute('data-withdrawn');
    view.rerender(show(''));
    expect([text(), folding()]).toEqual(['All done.', true]);
    act(() => { vi.advanceTimersByTime(300); });
    expect([text(), folding()]).toEqual(['', false]);

    view.rerender(show('Second try'));
    view.rerender(show(''));
    expect(folding()).toBe(true);
    // The next answer does not wait for the last one to finish leaving.
    view.rerender(show('Third'));
    expect([text(), folding()]).toEqual(['Third', false]);

    // Text that ends with the run is the saved answer, not a withdrawal.
    view.rerender(show('', false));
    expect([text(), folding()]).toEqual(['', false]);
  } finally { vi.useRealTimers(); }
});

it('says that the plan is being written, since the plan has no row of its own', () => {
  const answer: Message = { id: 'a', conversationId: 'chat', role: 'assistant', content: 'I will plan this first.', reasoning: '', status: 'streaming', createdAt: 0 };
  const draft = (status?: string) => [
    event(1, 'item.started', { item: { id: 'd', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 0, payload: { callId: 'c', name: 'todo_write', arguments: {} } } }),
    ...(status ? [event(2, 'item.completed', { itemId: 'd', status, endedAt: 1 })] : []),
  ];
  const view = render(<ActivityTimeline {...real} collapseWork generating events={draft()} messages={[answer]} />);
  expect(screen.getByRole('status')).toHaveTextContent('Updating the plan');
  expect(view.container.querySelectorAll('.command-run-card')).toHaveLength(0);
  // Then the answer speaks for itself again.
  view.rerender(<ActivityTimeline {...real} collapseWork generating events={draft('completed')} messages={[answer]} />);
  expect(screen.queryByRole('status')).toBeNull();
});

it('folds a thought where it stood while the next step starts below it', () => {
  vi.useFakeTimers();
  try {
    const message = { ...assistant('streaming'), content: '', reasoning: 'The list never sees the query.' };
    const step = event(2, 'tool_call', { name: 'execute_command', arguments: { command: 'npm test' } }, 'call');
    const show = (events: SessionEvent[], generating = true) => <ActivityTimeline {...real} messages={[message]} events={events} generating={generating} collapseWork />;
    const { container, rerender } = render(show([]));
    act(() => { vi.advanceTimersByTime(300); });
    const pane = screen.getByTestId('live-pane');
    expect(pane).toHaveTextContent('The list never sees the query.');
    rerender(show([event(1, 'reasoning', { text: message.reasoning, durationMs: 900 }), step]));
    expect(screen.getByTestId('live-pane')).toBe(pane);
    expect(pane).toHaveAttribute('data-open', 'false');
    const order = [...container.querySelectorAll('[data-testid=turn-reasoning], [data-testid=live-pane], [data-testid=command-run-card]')].map(node => node.getAttribute('data-testid'));
    expect(order).toEqual(['turn-reasoning', 'live-pane', 'command-run-card']);
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.queryByTestId('live-pane')).toBeNull();
    // Stopping a run folds what it was producing instead of removing it.
    act(() => { toolOutput.append('chat', toolOperationId('call', 'run'), 'stdout', 'running\n'); vi.advanceTimersByTime(700); });
    expect(screen.getByTestId('live-pane')).toHaveTextContent('running');
    rerender(show([event(1, 'reasoning', { text: message.reasoning, durationMs: 900 }), step, event(3, 'turn_end', {})], false));
    expect(screen.getByTestId('live-pane')).toHaveAttribute('data-open', 'false');
  } finally { vi.useRealTimers(); }
});

it('shows output in one place when a second row is opened', () => {
  vi.useFakeTimers();
  try {
    const message = { ...assistant('streaming'), content: '', reasoning: '' };
    const events = [event(1, 'tool_call', { name: 'execute_command', arguments: { command: 'npm run build' } }, 'first'), event(2, 'tool_result', { name: 'execute_command', result: { stdout: 'built', exitCode: 0 } }, 'first'),
      event(3, 'tool_call', { name: 'execute_command', arguments: { command: 'npm test' } }, 'second')];
    render(<ActivityTimeline {...real} messages={[message]} events={events} generating collapseWork />);
    fireEvent.click(screen.getByLabelText('Ran npm run build'));
    act(() => { toolOutput.append('chat', toolOperationId('second', 'run'), 'stdout', 'running\n'); vi.advanceTimersByTime(700); });
    expect(screen.getByTestId('live-pane')).toHaveAttribute('data-open', 'true');
    // Nothing else happens in the run, so the click alone has to do it.
    fireEvent.click(screen.getByLabelText('Running npm test'));
    expect(screen.getByTestId('live-pane')).toHaveAttribute('data-open', 'false');
  } finally { vi.useRealTimers(); }
});

it('hides what a step is producing once its row is open', () => {
  vi.useFakeTimers();
  try {
    const message = { ...assistant('streaming'), content: '', reasoning: 'The list never sees the query.' };
    render(<ActivityTimeline {...real} messages={[message]} events={[]} generating collapseWork />);
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent.click(screen.getByLabelText('Thinking'));
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.queryByTestId('live-pane')).toBeNull();
    expect(screen.getByTestId('turn-reasoning')).toHaveTextContent('The list never sees the query.');
  } finally { vi.useRealTimers(); }
});
