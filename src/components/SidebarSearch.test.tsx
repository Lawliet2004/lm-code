import { expect, it } from 'vitest';
import { searchSummary } from './SidebarSearch';

it('counts threads and matching messages apart', () => {
  expect(searchSummary(4, 20, true)).toBe('4 threads · 20+ matching messages');
  expect(searchSummary(1, 1, false)).toBe('1 thread · 1 matching message');
  expect(searchSummary(0, 1, true)).toBe('1+ matching messages');
  expect(searchSummary(3, 0, false)).toBe('3 threads');
  expect(searchSummary(0, 0, false)).toBe('');
});
