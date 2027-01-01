import { useEffect, useRef, type KeyboardEvent } from 'react';
import { api, nativeAvailable } from '../lib/api';

/** Up in an empty message box brings back what was sent before, as in a shell.
 * Once the text is changed, the arrows move the caret again. */
export function usePromptRecall(owner: string, conversationId: string | null, draft: string, show: (text: string) => void) {
  const state = useRef<{ list: string[]; at: number; text: string; asking: boolean }>({ list: [], at: -1, text: '', asking: false });
  const latest = useRef({ draft, show });
  latest.current = { draft, show };
  useEffect(() => { state.current = { list: [], at: -1, text: '', asking: false }; }, [owner]);

  function put(at: number) {
    const now = state.current;
    if (at >= now.list.length) return;
    now.at = at;
    now.text = at < 0 ? '' : now.list[at];
    latest.current.show(now.text);
  }
  return function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!nativeAvailable || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
    const now = state.current;
    const recalling = now.at >= 0 && draft === now.text;
    if (!recalling && (draft !== '' || event.key === 'ArrowDown')) return false;
    event.preventDefault();
    if (recalling) { put(now.at + (event.key === 'ArrowUp' ? 1 : -1)); return true; }
    if (now.asking) return true;
    now.asking = true;
    void api.recentPrompts(conversationId).then(list => {
      if (state.current !== now) return;
      now.list = list;
      // Something may have been typed meanwhile.
      if (latest.current.draft === '') put(0);
    }, () => {}).finally(() => { now.asking = false; });
    return true;
  };
}
