import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thought } from '../lib/activityFeed';
import { stepOf } from '../lib/activityFeed';
import { toolOutput } from '../lib/toolOutput';
import type { Message } from '../lib/types';
import { LivePane } from './LivePane';

const thought = (text: string, index = 0): Thought => ({ seq: 1, index, text, thinking: true });
let calls = 0;
const step = (name: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) => stepOf({
  id: `call-${++calls}`, conversationId: 'chat', role: 'tool', reasoning: '', status: 'streaming', createdAt: 1,
  content: JSON.stringify({ request: { name, arguments: args, ...more }, result: {} }),
} as Message);
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const pane = () => screen.queryByTestId('live-pane');

describe('what the newest step is producing', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows a thought while it forms, without the title its row carries', () => {
    const { rerender } = render(<LivePane thought={thought('**Checking the list**\n\nThe list never sees the `query`.')} />);
    expect(pane()).toBeNull();
    pass(300);
    expect(pane()!.textContent).toBe('The list never sees the query.');
    rerender(<LivePane thought={thought('**Checking the list**\n\nThe list never sees the `query`.\n\n**Next**\n\n- A helper\n- A test')} />);
    expect(pane()!.textContent).toBe('The list never sees the query.\n• A helper\n• A test');
  });

  it('folds away when the thought is over, and keeps its text until it has', () => {
    const { rerender } = render(<LivePane thought={thought('Reading the list first.')} />);
    pass(300);
    rerender(<LivePane />);
    expect(pane()).toHaveAttribute('data-open', 'false');
    expect(pane()).toHaveTextContent('Reading the list first.');
    pass(300);
    expect(pane()).toBeNull();
  });

  it('shows nothing for thoughts and steps that are over at once', () => {
    const { rerender } = render(<LivePane thought={thought('Short.')} />);
    pass(200);
    rerender(<LivePane />);
    pass(2000);
    expect(pane()).toBeNull();
    const quick = step('execute_command', { command: 'ls' });
    toolOutput.append('chat', quick.message.id, 'stdout', 'a.ts\n');
    rerender(<LivePane step={quick} />);
    pass(500);
    expect(pane()).toBeNull();
  });

  it('shows the last lines a command prints, in its own colors', () => {
    const running = step('execute_command', { command: 'npm test' });
    const { container } = render(<LivePane step={running} />);
    pass(700);
    expect(pane()).toBeNull();
    act(() => { toolOutput.append('chat', running.message.id, 'stdout', Array.from({ length: 60 }, (_, line) => `line ${line}\n`).join('') + '\u001b[32m✓\u001b[0m done\n'); vi.advanceTimersByTime(40); });
    expect(pane()!.textContent).toMatch(/line 58line 59✓ done$/);
    expect(pane()!.textContent).not.toContain('line 19');
    expect(container.querySelector('.live-pane span[style*="color"]')).toHaveTextContent('✓');
  });

  it('shows the text of a file while it is written, and the lines an edit adds', () => {
    const draft = step('workspace_create_file', { path: 'src/a.ts' }, { draft: true });
    const { rerender } = render(<LivePane step={draft} />);
    pass(700);
    act(() => { toolOutput.append('chat', draft.message.id, 'written', 'export const a = 1;\nexport co'); vi.advanceTimersByTime(40); });
    expect(pane()!.querySelector('code')!.textContent).toBe('export const a = 1;\nexport co');
    rerender(<LivePane step={step('workspace_edit_file', { path: 'src/a.ts', old_text: 'a = 1', new_text: 'a = 2' })} />);
    pass(700);
    expect(pane()!.querySelector('code')!.textContent).toBe('a = 2');
  });

  it('has nothing to say about a step that only looks', () => {
    render(<LivePane step={step('read_file', { path: 'src/a.ts' })} />);
    pass(3000);
    expect(pane()).toBeNull();
  });
});
