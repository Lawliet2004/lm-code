import { useEffect, useRef, useState } from 'react';
import { hasFilters, NO_FILTERS, sinceTime, type SearchFilters } from '../lib/savedSearches';

/** The sidebar's search field and its filters. Closing the field clears both. */
export function useSidebarSearch(search: string, onSearch: (search: string) => void) {
  const [opened, setOpened] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const input = useRef<HTMLInputElement>(null);
  const query = search.trim();
  const visible = opened || Boolean(query);
  useEffect(() => { if (!visible) setFilters(NO_FILTERS); }, [visible]);
  useEffect(() => {
    const show = () => {
      setOpened(true);
      input.current?.focus();
    };
    window.addEventListener('lmcode-search', show);
    return () => window.removeEventListener('lmcode-search', show);
  }, []);
  return {
    input, query, visible, filters, setFilters,
    /** Results replace the thread list. Filters alone are enough. */
    active: visible && (Boolean(query) || hasFilters(filters)),
    since: sinceTime(filters.since),
    open: () => setOpened(true),
    close: () => { onSearch(''); setOpened(false); },
    apply: (next: SearchFilters & { query: string }) => {
      setOpened(true);
      onSearch(next.query);
      setFilters({ project: next.project, role: next.role, model: next.model, since: next.since });
    },
  };
}
