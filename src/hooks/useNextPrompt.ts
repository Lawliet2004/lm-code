import { useEffect, useRef, useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import type { Message, ModelSelection } from '../lib/types';

/** By the answer it follows. An empty text means that there is nothing to offer. */
const known = new Map<string, string>();

/** Asks once, when an answer has just finished in the open thread. */
export function useNextPrompt({ conversationId, on, generating, last, model }: {
  conversationId: string; on: boolean; generating: boolean; last?: Pick<Message, 'id' | 'role' | 'status'>; model?: ModelSelection;
}) {
  const [, redraw] = useState(0);
  const state = useRef({ thread: conversationId, generating, due: false });
  useEffect(() => {
    const now = state.current;
    if (now.thread !== conversationId) state.current = { thread: conversationId, generating, due: false };
    else if (now.generating && !generating) now.due = true;
    state.current.generating = generating;
    if (!on || !nativeAvailable || generating || !state.current.due || !last || last.role !== 'assistant' || last.status === 'streaming') return;
    state.current.due = false;
    if (last.status !== 'complete' || known.has(last.id)) return;
    const { id } = last;
    let shown = true;
    void api.suggestNextPrompt(conversationId, model).then(text => {
      known.set(id, text ?? '');
      if (shown) redraw(value => value + 1);
    }, () => { /* A suggestion is not worth an error. */ });
    return () => { shown = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the model is read when an answer ends
  }, [conversationId, on, generating, last?.id, last?.status]);
  const text = on && !generating && last ? known.get(last.id) ?? '' : '';
  return { text, dismiss: () => { if (last) { known.set(last.id, ''); redraw(value => value + 1); } } };
}
/** For tests. */
export const forgetSuggestions = () => known.clear();
