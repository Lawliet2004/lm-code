import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { composeMessage, type Attachment } from '../lib/attachments';
import { prependQuotesToDraft, type QuotedSelection } from '../lib/quotes';

export interface PromptDraft {
  draft: string;
  attachments: Attachment[];
  quotes: QuotedSelection[];
}

export interface PromptSummary {
  id: string;
  preview: string;
  createdAt: number;
  files: number;
  quotes: number;
}

function mergePrompt(current: PromptDraft, saved: PromptDraft): PromptDraft {
  const draft = [current.draft, saved.draft].filter(Boolean).join('\n\n');
  if (draft.length > 100_000 || current.attachments.length + saved.attachments.length > 8 ||
      current.quotes.length + saved.quotes.length > 6) {
    throw new Error('This prompt will not fit. Stash the current draft first.');
  }
  // A prompt can be restored more than once. Keep each chip independently removable.
  const attachments = [...current.attachments, ...saved.attachments.map(file => ({ ...file, id: crypto.randomUUID() }))];
  const quotes = [...current.quotes, ...saved.quotes.map(quote => ({ ...quote, id: crypto.randomUUID() }))];
  composeMessage(prependQuotesToDraft(draft, quotes), attachments);
  return { draft, attachments, quotes };
}

export function usePromptStash(owner: string, current: PromptDraft, blocked: boolean,
  apply: (next: PromptDraft) => void, focus: () => void) {
  const [entries, setEntries] = useState<PromptSummary[] | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);
  const latest = useRef({ ...current, blocked });
  latest.current = { ...current, blocked };
  const hasPrompt = Boolean(current.draft.trim() || current.attachments.length || current.quotes.length);
  useLayoutEffect(() => {
    setEntries(null);
    setNotice('');
    setError('');
    setBusy(false);
    return () => { pending.current = null; };
  }, [owner]);
  const dismiss = useCallback(() => {
    // A read may still be in flight when the user dismisses the picker.
    pending.current = null;
    setBusy(false);
    setEntries(null);
    setNotice('');
    setError('');
  }, []);
  function close() {
    dismiss();
    focus();
  }
  async function run(action: 'save' | 'open' | 'shortcut' | 'restore' | 'delete', id = '') {
    if (pending.current || blocked) return;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    setError('');
    setNotice('');
    const unchanged = () => !latest.current.blocked && latest.current.draft === current.draft &&
      latest.current.attachments === current.attachments && latest.current.quotes === current.quotes;
    try {
      if (action === 'save' || (action === 'shortcut' && hasPrompt)) {
        // Never clear a draft that would exceed the message limit on restore.
        composeMessage(prependQuotesToDraft(current.draft, current.quotes), current.attachments);
        await api.stashPrompt(current);
        if (pending.current !== request) return;
        if (!unchanged()) {
          setNotice('Saved the earlier draft. Your latest changes are still here.');
          return;
        }
        apply({ draft: '', attachments: [], quotes: [] });
        close();
        setNotice('Prompt stashed on this device.');
        return;
      }
      if (action === 'delete') {
        await api.deleteStashedPrompt(id);
        if (pending.current === request) setEntries(list => list?.filter(row => row.id !== id) ?? null);
        return;
      }
      if (action === 'open' || action === 'shortcut') {
        const list = await api.listStashedPrompts();
        if (pending.current !== request || !unchanged()) return;
        if (action === 'open' || list.length !== 1) {
          setEntries(list);
          return;
        }
        id = list[0].id;
      }
      const saved = await api.readStashedPrompt(id);
      if (pending.current !== request) return;
      if (!unchanged()) {
        setNotice('The draft changed. Open the stash to restore your prompt again.');
        return;
      }
      apply(mergePrompt(current, saved));
      close();
    } catch (e) {
      if (pending.current === request) setError(errorMessage(e));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return { hasPrompt, entries, busy, notice, error, run, close, dismiss };
}
