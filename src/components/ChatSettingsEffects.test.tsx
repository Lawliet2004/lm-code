import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRunAnnouncements, type RunPhase } from '../hooks/useRunAnnouncements';
import { useWindowTitle } from '../hooks/useWindowTitle';
import { updateChatSettings, type ScreenReaderAnnouncements, type ToolCallsVisibility } from '../lib/chatSettings';
import { Streaming } from '../lib/responseStreaming';
import { loadThreadSettings, type ResponseStreamingMode } from '../lib/threadSettings';
import type { Message, SessionEvent } from '../lib/types';
import { ActivityTimeline } from './ActivityTimeline';
import { Announcer } from './Announcer';
import { MessageBody, ToolMessage } from './ConversationTurn';

beforeEach(() => { localStorage.clear(); act(() => { updateChatSettings({ toolCallsInChat: 'all', screenReaderAnnouncements: 'status' }); }); });

const event = (seq: number, eventType: string, payload: unknown, toolCallId?: string): SessionEvent =>
  ({ id: String(seq), conversationId: 'chat', runId: 'run', seq, eventType, payload, toolCallId, createdAt: seq, ignorable: false });
const call = (seq: number, id: string, command: string, exitCode?: number): SessionEvent[] => [
  event(seq, 'tool_call', { name: 'shell_run', arguments: { command } }, id),
  ...(exitCode === undefined ? [] : [event(seq + 1, 'tool_result', { name: 'shell_run', result: { exitCode, stdout: 'out', stderr: exitCode ? 'broken' : '' } }, id)]),
];
const answer = (content: string, status: Message['status'] = 'streaming'): Message =>
  ({ id: 'answer', conversationId: 'chat', role: 'assistant', status, content, reasoning: '', createdAt: 1 });
const parts = { renderMessage: (message: Message) => <MessageBody message={message} suppressReasoning />, renderTool: (message: Message) => <ToolMessage message={message} />, collapseWork: true };
const turn = (events: SessionEvent[], messages: Message[], generating = true) => <ActivityTimeline {...parts} events={events} messages={messages} generating={generating} />;
const hide = (toolCallsInChat: ToolCallsVisibility) => act(() => { updateChatSettings({ toolCallsInChat }); });

describe('Tool calls in chat', () => {
  const events = [
    ...call(1, 'a', 'npm run build', 0), ...call(3, 'b', 'npm test', 1),
    event(5, 'model_response', { content: 'The tests fail, so I look closer.', final: false }), ...call(6, 'c', 'npm run lint'),
  ];
  const messages = [answer('The tests fail, so I look closer.')];

  it('shows every step unless asked not to', () => {
    render(turn(events, messages));
    for (const command of ['npm run build', 'npm test', 'npm run lint']) expect(screen.getByText(command)).toBeInTheDocument();
  });

  it('hides what went well, keeps failures, and names the running step in the status line', () => {
    hide('hideSuccessful');
    render(turn(events, messages));
    expect(screen.queryByText('npm run build')).toBeNull();
    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('npm run lint');
    expect(screen.getByText('The tests fail, so I look closer.')).toBeInTheDocument();
  });

  it('leaves out notes between the steps in zen, but not failures', () => {
    hide('zen');
    render(turn(events, messages));
    expect(screen.queryByText('The tests fail, so I look closer.')).toBeNull();
    expect(screen.queryByText('npm run build')).toBeNull();
    expect(screen.getByText('npm test')).toBeInTheDocument();
  });

  it('keeps all of it one click away once the answer is there', () => {
    hide('zen');
    const done = [...call(1, 'a', 'npm run build', 0), event(3, 'turn_end', { status: 'complete' })];
    render(<ActivityTimeline {...parts} events={done} messages={[answer('Built.', 'complete')]} workLabel="Worked for 3s" />);
    expect(screen.getByText('Built.')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: /Worked for 3s/ }).click());
    expect(screen.getByText('npm run build')).toBeInTheDocument();
  });
});

describe('Response streaming', () => {
  const show = (mode: ResponseStreamingMode, message: Message) => <Streaming.Provider value={mode}><MessageBody message={message} suppressReasoning /></Streaming.Provider>;

  it('shows finished paragraphs, or nothing until the end', () => {
    const view = render(show('paragraphs', answer('First one.\n\nSecond is bei')));
    expect(view.container).toHaveTextContent('First one.');
    expect(view.container).not.toHaveTextContent('Second');
    view.rerender(show('complete', answer('First one.\n\nSecond is bei')));
    expect(view.container).not.toHaveTextContent('First');
    view.rerender(show('complete', answer('First one.\n\nSecond is being written.', 'complete')));
    expect(view.container).toHaveTextContent('Second is being written.');
  });

  it('says that work goes on while the text is held back', () => {
    render(<Streaming.Provider value="complete">{turn([], [answer('A long answer is being')])}</Streaming.Provider>);
    expect(screen.getByRole('status')).toHaveTextContent(/Thinking|Working/);
  });

  it('keeps showing answers as they arrive for people who never chose', () => {
    // Version 1 wrote this default together with any other change.
    localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { responseStreaming: 'paragraphs', autoSettleInactiveDays: 3 } }));
    expect(loadThreadSettings().defaults).toMatchObject({ responseStreaming: 'token', autoSettleInactiveDays: 3 });
    localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ version: 2, defaults: { responseStreaming: 'paragraphs' } }));
    expect(loadThreadSettings().defaults.responseStreaming).toBe('paragraphs');
  });
});

describe('Screen reader settings', () => {
  const spoken = () => [...screen.getByRole('log', { name: 'Thread progress' }).children].map(line => line.textContent);
  function Run({ phase, thread = 'a' }: { phase: RunPhase; thread?: string }) { useRunAnnouncements(thread, phase, 'done'); return null; }

  it('says when a turn starts, needs the person, and ends', () => {
    const view = render(<><Announcer /><Run phase="idle" /></>);
    for (const phase of ['working', 'waiting', 'working', 'idle'] as const) view.rerender(<><Announcer /><Run phase={phase} /></>);
    expect(spoken()).toEqual(['Working on your message.', 'Waiting for your approval.', 'The response is ready.']);
  });

  it('stays silent when another thread is opened', () => {
    const view = render(<><Announcer /><Run phase="working" /></>);
    view.rerender(<><Announcer /><Run phase="idle" thread="b" /></>);
    view.rerender(<><Announcer /><Run phase="working" thread="c" /></>);
    expect(spoken()).toEqual([]);
  });

  const speak = (level: ScreenReaderAnnouncements) => {
    act(() => { updateChatSettings({ screenReaderAnnouncements: level }); });
    const start = call(1, 'a', 'npm run build');
    const view = render(<><Announcer />{turn(start, [])}</>);
    const later = [...call(1, 'a', 'npm run build', 0), event(3, 'model_response', { content: 'Now I will **run** the tests.', final: false }), ...call(4, 'b', 'npm test')];
    view.rerender(<><Announcer />{turn(later, [answer('Now I will **run** the tests.')])}</>);
    return spoken();
  };
  it('reads messages only when asked', () => expect(speak('status')).toEqual([]));
  it('reads what the agent writes on the way', () => expect(speak('messages')).toEqual(['Now I will run the tests.']));
  it('reads each finished step too', () => expect(speak('everything')).toEqual([expect.stringContaining('npm run build'), 'Now I will run the tests.']));

  it('puts the state and the thread first in the window title', () => {
    function Title({ on }: { on: boolean }) { useWindowTitle(on, false, 'Fix the cart', 'Needs approval'); return null; }
    const view = render(<Title on />);
    expect(document.title).toBe('Needs approval · Fix the cart · LM Code');
    view.rerender(<Title on={false} />);
    expect(document.title).toBe('LM Code');
  });
});
