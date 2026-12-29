import { renderHook, act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useConversationSearch } from './useConversationSearch';

const search = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ api: { searchSessions: search } }));
it('pages scoped hits and discards old hits on a change of query', async () => {
  vi.useFakeTimers();
  try {
    const rows = Array.from({ length: 21 }, (_, i) => ({ messageId: String(i) }));
    search.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(20)).mockResolvedValueOnce([]);
    const { result, rerender } = renderHook(query => useConversationSearch(query, '["a"]', 'assistant'), { initialProps: 'book' });
    await act(async () => vi.advanceTimersByTimeAsync(210));
    expect(result.current.hits).toHaveLength(20);
    act(() => result.current.loadMore());
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(search).toHaveBeenLastCalledWith('book', 21, ['a'], 20, 'assistant');
    expect(result.current.hits).toHaveLength(21);
    rerender('other');
    expect(result.current.hits).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(210));
    expect(search).toHaveBeenLastCalledWith('other', 21, ['a'], 0, 'assistant');
  } finally { vi.useRealTimers(); }
});
