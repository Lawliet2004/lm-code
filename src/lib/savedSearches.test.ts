import { beforeEach, expect, it } from 'vitest';
import { loadSavedSearches, MAX_SAVED_SEARCHES, NO_FILTERS, SAVED_SEARCHES_KEY, sinceTime, storeSavedSearches, withSearch } from './savedSearches';

beforeEach(() => localStorage.clear());

it('resolves moving windows from today and rejects bad dates', () => {
  const now = new Date(2026, 11, 30, 15, 4);
  expect(sinceTime('7d', now)).toBe(new Date(2026, 11, 23).getTime());
  expect(sinceTime('2026-12-01', now)).toBe(new Date(2026, 11, 1).getTime());
  expect(sinceTime('', now)).toBeNull();
  expect(sinceTime('soon', now)).toBeNull();
});

it('stores searches, replaces one with the same name, and stops at the limit', () => {
  let saved = withSearch([], { ...NO_FILTERS, name: ' Release ', query: 'deploy' });
  saved = withSearch(saved, { ...NO_FILTERS, name: 'release', query: 'ship', role: 'user' });
  expect(saved).toHaveLength(1);
  storeSavedSearches(saved);
  expect(loadSavedSearches()).toMatchObject([{ name: 'release', query: 'ship', role: 'user' }]);
  for (let i = saved.length; i < MAX_SAVED_SEARCHES; i++) saved = withSearch(saved, { ...NO_FILTERS, name: `s${i}`, query: '' });
  expect(() => withSearch(saved, { ...NO_FILTERS, name: 'one more', query: '' })).toThrow('Remove one first');
});

it('ignores damaged storage', () => {
  localStorage.setItem(SAVED_SEARCHES_KEY, '{');
  expect(loadSavedSearches()).toEqual([]);
  localStorage.setItem(SAVED_SEARCHES_KEY, JSON.stringify([null, { id: 'a', name: 'x' }, { ...NO_FILTERS, id: 'b', name: 'ok', query: '' }, { ...NO_FILTERS, id: 'c', name: 'role', query: '', role: 'other' }]));
  expect(loadSavedSearches().map(item => item.id)).toEqual(['b']);
});
