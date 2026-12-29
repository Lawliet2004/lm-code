import { describe, expect, it, vi } from 'vitest';
import { loadDraft, saveDraft, saveDraftDebounced, flushDraft, moveNewDraft } from './drafts';

describe('conversation drafts', () => {
  it('keeps chats independent and transfers the new-chat draft on creation', () => {
    saveDraft('draft-a', 'First unsent message');
    saveDraft('draft-b', 'Second unsent message');
    expect(loadDraft('draft-a')).toBe('First unsent message');
    expect(loadDraft('draft-b')).toBe('Second unsent message');
    saveDraft(null, 'Typing ahead');
    moveNewDraft('draft-created');
    expect(loadDraft('draft-created')).toBe('Typing ahead');
    expect(loadDraft(null)).toBe('');
    expect(localStorage.getItem('lmcode-draft:draft-created')).toBe('Typing ahead');
    saveDraft('draft-a', '');
    expect(localStorage.getItem('lmcode-draft:draft-a')).toBeNull();
    expect(loadDraft('draft-b')).toBe('Second unsent message');
  });
  it('releases saved copies after direct writes, flushes and debounced writes', () => {
    vi.useFakeTimers();
    try {
      saveDraft('direct', 'original');
      saveDraftDebounced('flush', 'original');
      saveDraftDebounced('timer', 'original');
      expect(loadDraft('timer')).toBe('original');
      flushDraft('flush');
      vi.advanceTimersByTime(250);
      for (const id of ['direct', 'flush', 'timer']) {
        localStorage.setItem('lmcode-draft:' + id, 'updated by another window');
        expect(loadDraft(id)).toBe('updated by another window');
        saveDraft(id, '');
        expect(loadDraft(id)).toBe('');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains failed removals until a successful retry', () => {
    saveDraft('remove', 'old');
    const failure = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw Error('offline'); });
    try {
      expect(() => saveDraft('remove', '')).toThrow('kept for this session');
      expect(loadDraft('remove')).toBe('');
    } finally {
      failure.mockRestore();
    }
    saveDraft('remove', '');
    expect(localStorage.getItem('lmcode-draft:remove')).toBeNull();
  });

  it('loads a draft from disk and keeps session text if persistence fails', () => {
    localStorage.setItem('lmcode-draft:existing', 'Saved across reload');
    expect(loadDraft('existing')).toBe('Saved across reload');
    const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota'); });
    expect(() => saveDraft('quota-draft', 'Keep this text')).toThrow('kept for this session');
    expect(loadDraft('quota-draft')).toBe('Keep this text');
    failure.mockRestore();
  });
});
