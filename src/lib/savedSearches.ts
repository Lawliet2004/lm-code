/** Narrows a thread search. An empty value leaves that part open. */
export interface SearchFilters {
  project: string;
  role: string;
  model: string;
  /** A day (`2026-12-01`) or a moving window (`7d`). */
  since: string;
}

export interface SavedSearch extends SearchFilters {
  id: string;
  name: string;
  query: string;
}

export const NO_FILTERS: SearchFilters = Object.freeze({ project: '', role: '', model: '', since: '' });
export const SINCE_WINDOWS = [['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']] as const;
export const SAVED_SEARCHES_KEY = 'lmcode.savedSearches.v1';
export const MAX_SAVED_SEARCHES = 30;
const ROLES = ['', 'user', 'assistant', 'tool'];

export const hasFilters = (filters: SearchFilters) => Boolean(filters.project || filters.role || filters.model || filters.since);

export const sameSearch = (a: SearchFilters & { query: string }, b: SearchFilters & { query: string }) =>
  a.query === b.query && a.project === b.project && a.role === b.role && a.model === b.model && a.since === b.since;

/** Midnight at the start of the period, so the answer is steady through the day. */
export function sinceTime(since: string, now = new Date()): number | null {
  if (!since) return null;
  const days = /^(\d{1,4})d$/.exec(since);
  if (days) return new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(days[1])).getTime();
  const time = new Date(since + 'T00:00:00').getTime();
  return Number.isNaN(time) ? null : time;
}

export function loadSavedSearches(): SavedSearch[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(SAVED_SEARCHES_KEY) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is SavedSearch => row && ['id', 'name', 'query', 'project', 'role', 'model', 'since']
      .every(key => typeof row[key] === 'string') && row.id && row.name && ROLES.includes(row.role)).slice(0, MAX_SAVED_SEARCHES);
  } catch { return []; }
}

/** Adds a search, or replaces the one with the same name. */
export function withSearch(saved: SavedSearch[], search: Omit<SavedSearch, 'id'>): SavedSearch[] {
  const name = search.name.trim();
  const existing = saved.find(item => item.name.toLowerCase() === name.toLowerCase());
  if (existing) return saved.map(item => (item === existing ? { ...search, name, id: existing.id } : item));
  if (saved.length >= MAX_SAVED_SEARCHES) throw new Error(`You can save ${MAX_SAVED_SEARCHES} searches. Remove one first.`);
  return [...saved, { ...search, name, id: crypto.randomUUID() }];
}

export function storeSavedSearches(saved: SavedSearch[]) {
  try { localStorage.setItem(SAVED_SEARCHES_KEY, JSON.stringify(saved)); }
  catch { throw new Error('Unable to save searches on this device.'); }
}
