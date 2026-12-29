import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ActivityTimeline, activityTools } from './ActivityTimeline';
import type { Message, SessionEvent } from '../lib/types';
const event = (seq: number, eventType: string, payload: unknown, toolCallId?: string, runId = 'run'): SessionEvent => ({ id: String(seq), conversationId: 'chat', runId, seq, eventType, payload, toolCallId, createdAt: seq, ignorable: false });
const assistant = (status: Message['status'] = 'complete'): Message => ({ id: 'answer', conversationId: 'chat', role: 'assistant', status, content: 'Answer first.', reasoning: 'Private thought.', createdAt: 1 });
const props = { renderMessage: (m: Message) => <p>{m.content}</p>, renderTool: (m: Message) => <p>{JSON.parse(m.content).request.name}</p> };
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
  expect(container.textContent).toMatch(/Reasoning.*web_search.*Answer first/s);
  expect(screen.getByTestId('turn-reasoning')).not.toHaveAttribute('open');
  expect(screen.getByText('web_search').closest('.activity-summary')).toBeNull();
});
it('keeps one reasoning disclosure mounted across streaming and completed replay', () => {
  const view = render(<ActivityTimeline {...props} messages={[assistant('streaming')]} events={[]} />);
  const disclosure = screen.getByTestId('turn-reasoning');
  fireEvent.click(screen.getByText('Reasoning'));
  view.rerender(<ActivityTimeline {...props} messages={[assistant()]} events={[event(1, 'reasoning', { text: 'Private thought.', durationMs: 1234 })]} />);
  expect(screen.getByTestId('turn-reasoning')).toBe(disclosure);
  expect(screen.getByText('Reasoning · 1.2s')).toBeInTheDocument();
});
it('respects the reasoning disclosure while streaming and after completion', () => {
  const message = { ...assistant('streaming'), content: '', reasoning: 'First thought' };
  const view = render(<ActivityTimeline {...props} messages={[message]} events={[]} generating />);
  const disclosure = screen.getByTestId('turn-reasoning');
  expect(disclosure).not.toHaveAttribute('open');
  expect(screen.getByText('First thought')).toHaveClass('reasoning-excerpt');
  fireEvent.click(screen.getByLabelText('Reasoning in progress'));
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
  fireEvent.click(screen.getByText('Reasoning'));
  fireEvent.click(screen.getByText('Reasoning'));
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
  expect(container.textContent).toMatch(/Reasoning · 1.2s.*First thought.*Inspecting.*read_file.*Reasoning · 2.3s.*Second thought.*Fixed/s);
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
  expect(screen.getByLabelText('Reasoning in progress')).toBeInTheDocument();
  view.rerender(<ActivityTimeline {...props} messages={[{ ...message, status: 'complete' }]} events={[tool, done, delta, started, delta]} />);
  expect(screen.getByTestId('turn-reasoning')).toBe(disclosure);
  fireEvent.click(disclosure.querySelector('summary')!);
  expect(view.container.textContent).toMatch(/Reasoning · 1.2s.*First thought.*read_file.*Inspecting/s);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
});

it('uses complete legacy reasoning when a typed journal item never finished', () => {
  const message = { ...assistant(), reasoning: 'A complete thought.' };
  const started = event(1, 'item.started', { item: { id: 'thought', runId: 'run', round: 0, kind: 'reasoning', status: 'running', startedAt: 10, payload: {} } });
  const delta = event(2, 'item.delta', { itemId: 'thought', delta: { text: 'A partial' } });
  const legacy = event(3, 'reasoning', { text: 'A complete thought.', durationMs: 400 });
  render(<ActivityTimeline {...props} messages={[message]} events={[started, delta, legacy]} />);
  expect(screen.getByText('Reasoning · 0.4s')).toBeInTheDocument();
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
  expect(screen.queryByText('A partial')).not.toBeInTheDocument();
});

it('shows a tool request while arguments are being written, then hands off to the recorded call', () => {
  const message = { ...assistant('streaming'), content: '', reasoning: '' };
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { phase: 'preparing', name: 'workspace_edit_file', arguments: {} } } });
  const update = event(2, 'item.updated', { itemId: 'draft', payload: { phase: 'preparing', name: 'workspace_edit_file', callId: 'call', arguments: { path: 'src/App.tsx' } } });
  const end = event(3, 'item.completed', { itemId: 'draft', status: 'completed', endedAt: 4 });
  const call = event(4, 'tool_call', { name: 'edit_file', arguments: { path: 'src/App.tsx' } }, 'call');
  const view = render(<ActivityTimeline {...props} messages={[message]} events={[start]} generating />);
  expect(screen.getByText('Preparing edit')).toBeInTheDocument();
  view.rerender(<ActivityTimeline {...props} messages={[message]} events={[start, update]} generating />);
  expect(screen.getByText('src/App.tsx')).toBeInTheDocument();
  view.rerender(<ActivityTimeline {...props} messages={[message]} events={[start, update, end, call]} generating />);
  expect(screen.queryByText('Preparing edit')).not.toBeInTheDocument();
  expect(screen.getByText('edit_file')).toBeInTheDocument();
});

it('counts the lines of a file while it is being written, without an arrow that opens nothing', () => {
  const message = { ...assistant('streaming'), content: '', reasoning: '' };
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'write_file', arguments: { path: 'src/new.ts' } } } });
  const update = event(2, 'item.updated', { itemId: 'draft', payload: { name: 'write_file', arguments: { path: 'src/new.ts' }, lines: 1240 } });
  const end = event(3, 'item.completed', { itemId: 'draft', status: 'interrupted', endedAt: 4 });
  const { container, rerender } = render(<ActivityTimeline {...props} messages={[message]} events={[start, update]} generating />);
  expect(container.querySelector('.live-tool-row')).toHaveTextContent('Preparing file src/new.ts');
  expect(container.querySelector('.live-tool-detail')).toHaveTextContent(`${(1240).toLocaleString()} lines`);
  expect(container.querySelector('.live-tool-row .lucide-chevron-right')).toBeNull();
  rerender(<ActivityTimeline {...props} messages={[message]} events={[start, update, end]} />);
  expect(container.querySelector('.live-tool-detail')).toBeNull();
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
  render(<ActivityTimeline {...props} messages={[{ ...assistant(), reasoning: '' }]} events={[start, end]} />);
  expect(screen.getByText('Tool request incomplete · not run')).toBeInTheDocument();
});

it('keeps an interrupted draft before a later tool call even without reasoning', () => {
  const message = { ...assistant(), reasoning: '' };
  const start = event(1, 'item.started', { item: { id: 'draft', runId: 'run', round: 0, kind: 'tool', status: 'running', startedAt: 1, payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } } } });
  const end = event(2, 'item.completed', { itemId: 'draft', status: 'interrupted', endedAt: 3 });
  const call = event(3, 'tool_call', { name: 'read_file' }, 'read');
  const result = event(4, 'tool_result', { name: 'read_file', result: {} }, 'read');
  const { container } = render(<ActivityTimeline {...props} messages={[message]} events={[start, end, call, result]} />);
  expect(container.textContent).toMatch(/Tool request incomplete · not run.*read_file.*Answer first/s);
});

it('does not group exploration across an unfinished tool request', () => {
  const message = { ...assistant('streaming'), reasoning: '' };
  const draft = event(3, 'item.started', { item: { id: 'draft', runId: 'run', round: 1, kind: 'tool', status: 'running', startedAt: 3, payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } } } });
  const events = [event(1, 'tool_call', { name: 'read_first', arguments: { path: 'a.ts' } }, 'first'),
    event(2, 'tool_result', { name: 'read_first', result: {} }, 'first'), draft,
    event(4, 'tool_call', { name: 'read_second', arguments: { path: 'b.ts' } }, 'second'),
    event(5, 'tool_result', { name: 'read_second', result: {} }, 'second')];
  const { container } = render(<ActivityTimeline {...props} messages={[message]} events={events} generating />);
  expect(container.textContent).toMatch(/read_first.*Preparing edit.*read_second/s);
  expect(container.querySelector('.activity-summary')).toBeNull();
});

it('preserves unrecorded live thought and falls back when journal text conflicts', () => {
  const message = { ...assistant('streaming'), content: 'Inspecting.', reasoning: 'First thought.Second thought.' };
  const events = [event(1, 'reasoning', { text: 'First thought.' }), event(2, 'tool_call', { name: 'read_file' }, 'read')];
  const view = render(<ActivityTimeline {...props} messages={[message]} events={events} generating />);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(2);
  expect(screen.getByLabelText('Reasoning in progress')).toBeInTheDocument();
  view.rerender(<ActivityTimeline {...props} messages={[message]} events={[event(1, 'reasoning', { text: 'Different thought.' })]} generating />);
  expect(screen.getAllByTestId('turn-reasoning')).toHaveLength(1);
  fireEvent.click(screen.getByText('Reasoning'));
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
  expect(groups.map(group => group.textContent)).toEqual(['Read 2 files', 'Read 2 files']);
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

it('keeps the last successful steps in place while the next command is prepared', () => {
  const events = [
    event(1, 'tool_call', { name: 'read_file', arguments: { path: 'a.ts' } }, 'a'),
    event(2, 'tool_result', { result: {} }, 'a'),
    event(3, 'tool_call', { name: 'read_file', arguments: { path: 'b.ts' } }, 'b'),
    event(4, 'tool_result', { result: {} }, 'b'),
    event(5, 'item.started', { item: { kind: 'tool', id: 'next', round: 1, runId: 'run', status: 'running', startedAt: 5, payload: { name: 'shell_run' } } }),
  ];
  const view = render(<ActivityTimeline {...props} messages={[]} events={events} generating />);
  expect(screen.getByText('Preparing command')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  const first = screen.getAllByText('read_file')[0];
  const calls = [...events, event(6, 'item.completed', { itemId: 'next', status: 'completed' }), event(7, 'tool_call', { name: 'shell_run' }, 'cmd')];
  view.rerender(<ActivityTimeline {...props} messages={[]} events={calls} generating />);
  expect(screen.getAllByText('read_file')[0]).toBe(first);
  expect(screen.getByRole('button', { name: 'Read 2 files' })).toHaveAttribute('aria-expanded', 'false');
  view.rerender(<ActivityTimeline {...props} messages={[]} events={[...calls, event(8, 'tool_result', { result: { exitCode: 0 } }, 'cmd')]} />);
  expect(screen.getByRole('button', { name: 'Read 2 files' })).toHaveAttribute('aria-expanded', 'false');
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

it('bounds mixed live work, pages its history, and leaves the answer untouched', () => {
  const tools: Message[] = Array.from({ length: 102 }, (_, index) => ({
    ...assistant(), id: 'row-' + index, role: 'tool', reasoning: '',
    content: JSON.stringify({ request: { name: ['read_file', 'edit_file', 'search_content', 'shell_run'][index % 4] }, result: {} }),
  }));
  const renderTool = (tool: Message) => <p data-tool={tool.id}>{tool.id}</p>;
  const view = render(<ActivityTimeline {...props} renderTool={renderTool} messages={tools} events={[]} collapseWork generating />);
  expect(view.container.querySelectorAll('[data-tool]')).toHaveLength(1);
  expect(screen.getByText('row-101')).toBeVisible();
  const history = screen.getByRole('button', { name: /101 steps/ });
  expect(history).toHaveTextContent('26 reads · 25 edits · 25 searches · 25 commands');
  fireEvent.click(history);
  expect(view.container.querySelectorAll('[data-tool]')).toHaveLength(21);
  fireEvent.click(screen.getByText('Show 20 more steps'));
  expect(screen.getByText('row-39')).toBeVisible();
  fireEvent.click(history);
  view.rerender(<ActivityTimeline {...props} renderTool={renderTool} messages={[...tools, assistant()]} events={[]} collapseWork workLabel="Worked for 25m" />);
  expect(screen.getByText('Answer first.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Worked for 25m · 102 steps' })).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(screen.getByText('Worked for 25m · 102 steps'));
  expect(screen.getByRole('button', { name: /^102 steps/ })).toBeVisible();
});

it('keeps decisions, errors, and running calls separate from compact history', () => {
  const rows: Message[] = Array.from({ length: 7 }, (_, index) => ({
    ...assistant(), id: 'step-' + index, role: 'tool', reasoning: '',
    status: index === 6 ? 'streaming' : 'complete',
    content: JSON.stringify({ request: { name: 'shell_run', decision: index === 5 ? 'pending' : undefined },
      result: index === 4 ? { isError: true } : {} }),
  }));
  render(<ActivityTimeline {...props} renderTool={tool => <p>{tool.id}</p>} messages={rows} events={[]} collapseWork generating />);
  expect(screen.getByRole('button', { name: /4 steps/ })).toBeVisible();
  for (const id of [4, 5, 6]) expect(screen.getByText('step-' + id)).toBeVisible();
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
