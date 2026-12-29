import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { composeMessage } from '../lib/attachments';
import { useSessionRuns } from '../hooks/useSessionRuns';
import { FollowUpQueue } from './FollowUpQueue';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it.each([undefined, 'data:image/png;base64,AA=='])('pauses to edit while preserving attachment %s', imageUrl => {
  const attachment = { id: 'file', name: 'example', size: 1, content: 'a', imageUrl };
  const items = [{ content: composeMessage('Old', [attachment]), steer: true }, { content: 'After', steer: false }];
  const onPause = vi.fn();
  const onChange = vi.fn();
  render(<FollowUpQueue items={items} paused={false} disabled={false} onPause={onPause} onChange={onChange} />);
  fireEvent.click(screen.getByLabelText('Move queued message 2 up'));
  expect(onChange).toHaveBeenLastCalledWith([items[1], items[0]]);
  fireEvent.click(screen.getByLabelText('Cancel queued message 2'));
  expect(onChange).toHaveBeenLastCalledWith([items[0]]);
  fireEvent.click(screen.getByLabelText('Edit queued message 1'));
  expect(onPause).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox')).toHaveValue('Old');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New' } });
  fireEvent.click(screen.getByText('Save edit'));
  expect(onChange).toHaveBeenLastCalledWith([{ content: composeMessage('New', [attachment]), steer: true }, items[1]]);
});

it('restores each queue paused until resumed and drops completed transcript bodies', () => {
  const items = [{ content: 'Wait', steer: false }];
  const first = renderHook(() => useSessionRuns());
  act(() => first.result.current.update('one', { followUps: items, generating: true }));
  first.unmount();
  const { result } = renderHook(() => useSessionRuns());
  expect(result.current.get('one')).toMatchObject({ followUps: items, queuePaused: true, queueRestored: true });
  expect(result.current.runs.one).toMatchObject({ followUps: items, queuePaused: true, queueRestored: true });
  act(() => result.current.update('one', { unread: false }));
  expect(result.current.get('one')).toMatchObject({ followUps: items, queuePaused: true, queueRestored: true });
  act(() => result.current.update('two', { unread: false }));
  expect(result.current.get('two').followUps).toEqual([]);
  act(() => result.current.update('one', { generating: true, messages: [{ id: 'msg', conversationId: 'one', content: 'answer',
    role: 'assistant', status: 'complete', createdAt: 1, reasoning: '' }], queuePaused: false }));
  act(() => result.current.update('one', { generating: false, unread: true }));
  expect(result.current.get('one')).toMatchObject({ followUps: items, messages: [], unread: true, queueRestored: false });
  act(() => result.current.forget('one'));
  expect(localStorage.getItem('lmcode:queue:one')).toBeNull();
});

it('warns when local storage is full and never resends the previous persisted queue', () => {
  localStorage.setItem('lmcode:queue:one', '[{"content":"old","steer":false}]');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  const { result } = renderHook(() => useSessionRuns());
  act(() => result.current.update('one', { followUps: [{ content: 'updated', steer: false }] }));
  expect(result.current.get('one').queueWarning).toBeTruthy();
  expect(localStorage.getItem('lmcode:queue:one')).toBeNull();
});
