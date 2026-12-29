import { renderHook, act } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { initialTranscript, refreshTranscript, useTranscriptPages } from './useTranscriptPages';
import type { Message } from '../lib/types';

const page = vi.hoisted(() => vi.fn());
const allMessages = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ api: { transcriptPage: page, messages: allMessages }, errorMessage: String }));
it('discards older pages when switching conversations during a read', async () => {
  const selection = { current: 1 };
  const apply = vi.fn();
  const messages: Message[] = [
    {
      id: 'start',
      conversationId: 'chat',
      role: 'user',
      content: '',
      reasoning: '',
      status: 'complete',
      createdAt: 1,
    },
  ];
  const { result } = renderHook(() => useTranscriptPages(messages, apply, selection, vi.fn()));
  act(() => result.current.remember(messages, true, 'hello'));
  page.mockResolvedValue({ messages: [], hasMore: false });
  await act(async () => {
    const request = result.current.loadEarlier!();
    selection.current++;
    await request;
  });
  expect(page).toHaveBeenCalledWith('chat', 'start');
  expect(apply).not.toHaveBeenCalled();
});

it('refreshes the persisted tail without dropping earlier opened turns or duplicating the boundary', async () => {
  const row: Message = {
    id: 'first',
    conversationId: 'chat',
    role: 'user',
    content: '',
    reasoning: '',
    status: 'complete',
    createdAt: 1,
  };
  const boundary = { ...row, id: 'second' };
  const saved = [
    { ...boundary, content: 'saved' },
    { ...row, id: 'last' },
  ];
  page.mockResolvedValue({ messages: saved, hasMore: true });
  expect(await refreshTranscript('chat', [row, boundary])).toEqual([row, ...saved]);
});

it('anchors search hits and pages forward without loading all messages', async () => {
  const rows = [{ id: 'hit', conversationId: 'chat' }] as Message[];
  page.mockResolvedValueOnce({ messages: rows, hasNewer: true });
  await initialTranscript('chat', 'hit');
  expect(page).toHaveBeenCalledWith('chat', undefined, 'hit');
  const apply = vi.fn();
  const { result } = renderHook(() => useTranscriptPages(rows, apply, { current: 1 }, vi.fn()));
  act(() => result.current.remember(rows, false, null, true));
  page.mockResolvedValueOnce({ messages: [{ id: 'later' }], hasNewer: false });
  await act(async () => {
    await result.current.loadNewer!();
  });
  expect(apply.mock.calls[0][0](rows)).toEqual([...rows, { id: 'later' }]);
  expect(result.current.loadNewer).toBeUndefined();
  expect(allMessages).not.toHaveBeenCalled();
});

it('replaces an old page with the newest one or the one around a message', async () => {
  const rows = [{ id: 'old', conversationId: 'chat' }] as Message[];
  const apply = vi.fn();
  const { result } = renderHook(() => useTranscriptPages(rows, apply, { current: 1 }, vi.fn()));
  act(() => result.current.remember(rows, false, null, true));
  expect(result.current.loadNewer).toBeDefined();
  page.mockResolvedValueOnce({ messages: [{ id: 'new', conversationId: 'chat' }], hasMore: true, hasNewer: false, firstPrompt: 'Hello' });
  let opened: Message[] | undefined;
  await act(async () => { opened = await result.current.open(); });
  expect(page).toHaveBeenLastCalledWith('chat', undefined, undefined);
  expect(opened?.[0].id).toBe('new');
  expect(apply).toHaveBeenCalledWith(opened);
  expect(result.current.loadNewer).toBeUndefined();
  page.mockResolvedValueOnce({ messages: [], hasMore: false, hasNewer: true, firstPrompt: null });
  await act(async () => { await result.current.open('hit'); });
  expect(page).toHaveBeenLastCalledWith('chat', undefined, 'hit');
});
