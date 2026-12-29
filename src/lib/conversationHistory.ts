import { forgetDraft } from './drafts';

export function removeFromHistory(history: { ids: string[]; cursor: number }, deleted: string[]) {
  const removed = new Set(deleted);
  const ids: string[] = [];
  let cursor = -1;
  for (let i = 0; i < history.ids.length; i++) {
    const id = history.ids[i];
    if (removed.has(id)) continue;
    if (ids.length === 0 || ids[ids.length - 1] !== id) {
      ids.push(id);
    }
    if (i <= history.cursor) {
      cursor = ids.length - 1;
    }
  }
  return { ids, cursor };
}

/** Called only after the corresponding database transaction committed. */
export function clearConversationCache(id: string | string[]) {
  const removed = new Set(Array.isArray(id) ? id : [id]);
  for (const key of removed) forgetDraft(key);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      const owner = /^lmcode:kw:(?:quiz|flashcards):([^:]+):/.exec(key)?.[1]
        ?? /^(?:lmcode:queue:|lmcode:bookmarks:|lmcode-draft:)(.+)$/.exec(key)?.[1];
      if (owner && removed.has(owner)) localStorage.removeItem(key);
    }
  } catch (error) { console.warn('Local thread cache could not be cleared', error); }
}
