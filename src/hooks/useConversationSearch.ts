import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { Hit } from '../lib/types';

const PAGE = 20;

export function useConversationSearch(query: string, scope: string, role: string) {
  const [attempt, retry] = useState(0);
  const [page, setPage] = useState(0);
  const [hits, setHits] = useState<Hit[]>([]);
  const [more, setMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setError] = useState('');
  useEffect(() => {
    setPage(0);
    setHits([]);
    setMore(false);
  }, [query, scope, role]);

  useEffect(() => {
    setError('');
    setSearching(Boolean(query));
    if (!query) return;
    if (Array.from(query).length > 200) {
      setSearching(false);
      setError('Use 200 characters or fewer.');
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rows = await api.searchSessions(query, PAGE + 1, JSON.parse(scope), page * PAGE, role || undefined);
        if (cancelled) return;
        setMore(rows.length > PAGE);
        setHits(previous => {
          const next = new Map((page ? previous : []).map(hit => [hit.messageId, hit]));
          for (const hit of rows.slice(0, PAGE)) next.set(hit.messageId, hit);
          return [...next.values()];
        });
      } catch {
        if (!cancelled) setError('Thread search failed. Try again.');
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, page ? 0 : 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, role, scope, page, attempt]);

  return { hits, more, searching, searchError, retry, loadMore: () => setPage(n => n + 1) };
}
