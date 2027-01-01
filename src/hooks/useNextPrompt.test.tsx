import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Chat } from '../components/Chat';
import { updateScopedThreadSetting } from '../lib/threadSettings';
import type { Message } from '../lib/types';
import { forgetSuggestions } from './useNextPrompt';

const calls = vi.hoisted(() => ({ suggestNextPrompt: vi.fn(async (): Promise<string | null> => 'Run the tests too'), recentPrompts: vi.fn(async (_id: string | null) => ['Third', '/plan Second', 'First']) }));
vi.mock('../lib/api', async original => ({ ...await original<object>(), nativeAvailable: true, api: { ...calls } }));
const message = (id: string, role: Message['role'], status: Message['status'] = 'complete'): Message => ({ id, conversationId: 't', role, content: id, reasoning: '', status, createdAt: 1 });
const props = { onSend: vi.fn(async () => {}), onCancel: vi.fn(), onConfigure: vi.fn(), ready: true, loading: false, modelLabel: 'Model', conversationKey: 't' };

function View({ generating, answer = 'complete' }: { generating: boolean; answer?: Message['status'] }) {
  const [draft, setDraft] = useState('');
  return <Chat {...props} generating={generating} draft={draft} onDraftChange={value => setDraft(typeof value === 'function' ? value(draft) : value)} messages={[message('ask', 'user'), message('answer', 'assistant', answer)]} />;
}
const box = () => screen.getByRole('textbox', { name: 'Message' });
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); forgetSuggestions(); updateScopedThreadSetting(null, 'suggestNext', true); });

it('offers the next message once an answer ends, and Tab takes it', async () => {
  const view = render(<View generating answer="streaming" />);
  expect(calls.suggestNextPrompt).not.toHaveBeenCalled();
  view.rerender(<View generating={false} answer="streaming" />);
  expect(calls.suggestNextPrompt).not.toHaveBeenCalled();
  view.rerender(<View generating={false} />);
  await waitFor(() => expect(box()).toHaveAttribute('placeholder', 'Run the tests too'));
  expect(calls.suggestNextPrompt).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(box(), { key: 'Tab' });
  expect(box()).toHaveValue('Run the tests too');
});

it('does not ask when a thread is only opened, when it failed, or when it is off', async () => {
  const view = render(<View generating={false} />);
  view.rerender(<View generating />);
  view.rerender(<View generating={false} answer="error" />);
  updateScopedThreadSetting(null, 'suggestNext', false);
  view.rerender(<View generating />);
  view.rerender(<View generating={false} />);
  await act(async () => {});
  expect(calls.suggestNextPrompt).not.toHaveBeenCalled();
});

it('goes away with Escape, and Tab moves on again', async () => {
  const view = render(<View generating />);
  view.rerender(<View generating={false} />);
  await waitFor(() => expect(box()).toHaveAttribute('placeholder', 'Run the tests too'));
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(box()).toHaveAttribute('placeholder', 'Ask a follow-up…');
  expect(fireEvent.keyDown(box(), { key: 'Tab' })).toBe(true);
});

it('takes the newest queued message back with Alt and Up', async () => {
  const onChangeQueue = vi.fn();
  function Queue() {
    const [draft, setDraft] = useState('');
    return <Chat {...props} generating draft={draft} onDraftChange={value => setDraft(typeof value === 'function' ? value(draft) : value)} messages={[message('ask', 'user')]}
      followUps={[{ content: 'One', steer: false }, { content: 'Two', steer: false }]} onChangeQueue={onChangeQueue} onPauseQueue={vi.fn()} onFollowUp={vi.fn()} />;
  }
  render(<Queue />);
  fireEvent.keyDown(box(), { key: 'ArrowUp', altKey: true });
  expect(onChangeQueue).toHaveBeenCalledWith([{ content: 'One', steer: false }]);
  expect(box()).toHaveValue('Two');
});

it('goes through sent messages with the arrows until the text is changed', async () => {
  render(<View generating={false} />);
  await userEvent.click(box());
  fireEvent.keyDown(box(), { key: 'ArrowUp' });
  await waitFor(() => expect(box()).toHaveValue('Third'));
  expect(calls.recentPrompts).toHaveBeenCalledWith('t');
  fireEvent.keyDown(box(), { key: 'ArrowUp' });
  // A command from before must not catch the arrows with its own list.
  expect(box()).toHaveValue('/plan Second');
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.keyDown(box(), { key: 'ArrowUp' });
  fireEvent.keyDown(box(), { key: 'ArrowUp' });
  expect(box()).toHaveValue('First');
  fireEvent.keyDown(box(), { key: 'ArrowDown' });
  expect(box()).toHaveValue('/plan Second');
  await userEvent.type(box(), '!');
  fireEvent.keyDown(box(), { key: 'ArrowUp' });
  expect(box()).toHaveValue('/plan Second!');
});
