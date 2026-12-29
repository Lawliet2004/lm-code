import { expect, it } from 'vitest';
import { clearConversationCache, removeFromHistory } from './conversationHistory';

it('keeps the cursor on the current visit after removing earlier visits', () => {
  expect(removeFromHistory({ ids: ['a', 'b', 'c'], cursor: 1 }, ['a'])).toEqual({ ids: ['b', 'c'], cursor: 0 });
  expect(removeFromHistory({ ids: ['a', 'b', 'a', 'd'], cursor: 2 }, ['a'])).toEqual({ ids: ['b', 'd'], cursor: 0 });
  expect(removeFromHistory({ ids: ['a', 'b'], cursor: 0 }, ['a'])).toEqual({ ids: ['b'], cursor: -1 });
});

it('collapses adjacent duplicate visits when an intermediate entry is deleted', () => {
  expect(removeFromHistory({ ids: ['a', 'b', 'a'], cursor: 2 }, ['b'])).toEqual({ ids: ['a'], cursor: 0 });
  expect(removeFromHistory({ ids: ['a', 'b', 'a', 'c'], cursor: 0 }, ['b'])).toEqual({ ids: ['a', 'c'], cursor: 0 });
  expect(removeFromHistory({ ids: ['a', 'b', 'c'], cursor: 1 }, ['b'])).toEqual({ ids: ['a', 'c'], cursor: 0 });
  expect(removeFromHistory({ ids: ['a', 'b'], cursor: 1 }, ['a', 'b'])).toEqual({ ids: [], cursor: -1 });
});

it('only clears exact conversation namespaces', () => {
  const keys = ['lmcode:kw:flashcards:abc:d', 'lmcode:kw:quiz:abc:q', 'lmcode-draft:abc', 'lmcode:queue:abc'];
  keys.forEach(key => localStorage.setItem(key, 'value'));
  localStorage.setItem('lmcode:kw:quiz:abcd:q', 'keep');
  clearConversationCache('abc');
  keys.forEach(key => expect(localStorage.getItem(key)).toBeNull());
  expect(localStorage.getItem('lmcode:kw:quiz:abcd:q')).toBe('keep');
  localStorage.clear();
});
