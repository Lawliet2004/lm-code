import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { composeMessage } from '../lib/attachments';
import type { Message } from '../lib/types';
import { Chat } from './Chat';

vi.mock('../lib/api', () => ({ nativeAvailable: false, errorMessage: String, api: {} }));
const props = { ready: true, loading: false, generating: false, onSend: vi.fn(), onCancel: vi.fn(), onConfigure: vi.fn() };

function message(id: string, role: Message['role'], content: string): Message {
  return { id, conversationId: 'fixture', role, content, status: 'complete', reasoning: '', createdAt: 0 };
}

const history = Array.from({ length: 20 }, (_, i) => [
  message(`u${i}`, 'user', `Question ${i + 1}`),
  message(`a${i}`, 'assistant', `**Answer ${i + 1}** with [a link](https://example.com)`),
]).flat();

function markers() {
  return within(screen.getByRole('navigation', { name: 'Conversation turns' })).getAllByRole('button');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps one stop per sent prompt and previews the final answer, omitting tools, reasoning and attachments', () => {
  const file = { id: 'f', name: 'result.txt', size: 7, content: 'private' };
  const messages = [
    message('intro', 'assistant', 'Earlier history'),
    message('start', 'user', composeMessage('> Old selection\n\nCheck this file', [file])),
    message('tool', 'tool', JSON.stringify({ request: { name: 'read_file' }, result: { text: 'tool body' } })),
    message('retry', 'assistant', 'Earlier draft'),
    { ...message('finish', 'assistant', '```ts\nconst raw = true;\nreturn raw;\n```\n\n**Fixed** the [file](file:///path).'), reasoning: 'thought' },
    message('photo', 'user', composeMessage('', [{ ...file, name: 'render.png', imageUrl: 'data:image/png;base64,AAAA' }])),
  ];
  render(<Chat {...props} messages={messages} pendingTurn={{ id: 'pending', conversationId: 'fixture', content: 'Unsent', createdAt: 1 }} />);
  const stops = markers();
  expect(stops).toHaveLength(2);
  expect(stops[0]).toHaveAccessibleName('Turn 1 of 2, Check this file');
  fireEvent.mouseEnter(stops[0]);
  const tip = screen.getByRole('tooltip');
  expect(tip).toHaveTextContent('Fixed the file.');
  expect(tip).not.toHaveTextContent(/private|thought|tool body|Earlier draft|raw|Old selection/);
  fireEvent.mouseEnter(stops[1]);
  expect(tip).toHaveTextContent('render.png');
  expect(tip).not.toHaveTextContent(/private|base64|Fixed/);
  fireEvent.mouseLeave(screen.getByRole('navigation', { name: 'Conversation turns' }));
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('tracks the reading position in a long thread and pauses live following as soon as a jump begins', () => {
  const { rerender } = render(<Chat {...props} messages={history} generating />);
  const stops = markers();
  expect(stops).toHaveLength(20);
  const scroll = screen.getByRole('region', { name: 'Conversation transcript' });
  const targets = screen.getAllByRole('article', { name: 'user message' });
  Object.defineProperties(scroll, { scrollHeight: { value: 6000 }, clientHeight: { value: 500 } });
  targets.forEach((target, i) => {
    vi.spyOn(target, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, i * 300 - scroll.scrollTop, 120, 48));
  });
  scroll.scrollTop = 900;
  fireEvent.scroll(scroll);
  expect(stops[3]).toHaveAttribute('aria-current', 'location');
  scroll.scrollTop = 5500;
  fireEvent.scroll(scroll);
  expect(stops[19]).toHaveAttribute('aria-current', 'location');
  fireEvent.mouseEnter(stops[8]);
  expect(screen.getByRole('tooltip')).toHaveTextContent('Answer 9 with a link');
  expect(scroll.scrollTop).toBe(5500);
  scroll.scrollTo = vi.fn();
  fireEvent.click(stops[8]);
  expect(scroll.scrollTo).toHaveBeenCalledWith({ top: 2380, behavior: 'smooth' });
  expect(targets[8]).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
  // Still within the normal bottom-follow threshold during the animated jump.
  scroll.scrollTop = 5480;
  fireEvent.scroll(scroll);
  rerender(<Chat {...props} generating messages={[...history, { ...message('live', 'assistant', 'More'), status: 'streaming' }]} />);
  expect(scroll.scrollTop).toBe(5480);
  expect(screen.getByRole('button', { name: 'Jump to latest message' })).toBeInTheDocument();
});

it('allows keyboard browsing and instant jumps with reduced motion, without interrupting the reply', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  const keyboard = userEvent.setup();
  render(<Chat {...props} generating messages={history.slice(0, 6)} />);
  const stops = markers();
  expect(stops.filter(stop => stop.tabIndex === 0)).toEqual([stops[2]]);
  act(() => stops[2].focus());
  await keyboard.keyboard('{Home}{ArrowDown}');
  expect(stops[1]).toHaveFocus();
  expect(screen.getByRole('tooltip')).toHaveTextContent('Question 2');
  await keyboard.keyboard('{Escape}');
  expect(props.onCancel).not.toHaveBeenCalled();
  expect(screen.queryByRole('tooltip')).toBeNull();
  await keyboard.keyboard('{ArrowUp}');
  expect(stops[0]).toHaveFocus();
  await keyboard.keyboard('{End}{ArrowUp}');
  const target = screen.getAllByRole('article', { name: 'user message' })[1];
  const scroll = screen.getByRole('region', { name: 'Conversation transcript' });
  scroll.scrollTo = vi.fn();
  await keyboard.keyboard('{Enter}');
  expect(target).toHaveFocus();
  expect(scroll.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
});

it('keeps the preview inside a short pane and lets the preview itself activate a turn', () => {
  const callbacks = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private update: () => void) {}
    observe() { callbacks.add(this.update); }
    disconnect() { callbacks.delete(this.update); }
  });
  render(<Chat {...props} messages={history.slice(0, 12)} />);
  const stops = markers();
  const nav = screen.getByRole('navigation', { name: 'Conversation turns' });
  const track = stops[0].parentElement!;
  Object.defineProperty(nav, 'clientHeight', { value: 90 });
  Object.defineProperty(track, 'clientHeight', { value: 90 });
  stops.forEach((stop, i) => {
    Object.defineProperties(stop, { offsetTop: { value: i * 15 }, offsetHeight: { value: 15 } });
  });
  fireEvent.mouseEnter(stops[0]);
  const tip = screen.getByRole('tooltip');
  Object.defineProperty(tip, 'offsetHeight', { value: 60 });
  act(() => callbacks.forEach(update => update()));
  expect(tip.style.top).toBe('0px');
  expect(tip.style.transform).toBe('translateY(0px)');
  fireEvent.mouseEnter(stops[5]);
  expect(tip.style.transform).toBe('translateY(30px)');
  const scroll = screen.getByRole('region', { name: 'Conversation transcript' });
  scroll.scrollTo = vi.fn();
  fireEvent.click(within(tip).getByText('Question 6'));
  expect(screen.getAllByRole('article', { name: 'user message' })[5]).toHaveFocus();
  expect(scroll.scrollTo).toHaveBeenCalledOnce();
});

it('drops previews on thread changes and hides the track when there is nothing to navigate', () => {
  const { rerender } = render(<Chat {...props} messages={history.slice(0, 4)} conversationKey="fixture" />);
  fireEvent.mouseEnter(markers()[0]);
  expect(screen.getByRole('tooltip')).toHaveTextContent('Question 1');
  rerender(<Chat {...props} messages={history.slice(4, 8)} conversationKey="other" />);
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(markers()[0]).toHaveAccessibleName(/Question 3/);
  for (const messages of [history.slice(0, 2), []]) {
    rerender(<Chat {...props} messages={messages} />);
    expect(screen.queryByRole('navigation', { name: 'Conversation turns' })).toBeNull();
  }
});
