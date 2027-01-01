import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { removeFromHistory } from '../lib/conversationHistory';
import { useOverrides, withShortcut } from '../lib/keybindings';

/** Commit a visit only after the selected conversation finishes loading. */
export function useConversationNavigation(
  activeId: string | null,
  navigationBusy: boolean,
  selectConversation: (id: string, fromHistory: boolean, cursor: number) => Promise<void>,
) {
  const overrides = useOverrides();
  const [navigation, setNavigation] = useState<{ ids: string[]; cursor: number }>({ ids: [], cursor: -1 });
  function visit(id: string, cursor?: number) {
    setNavigation(current => {
      if (cursor !== undefined) return current.ids[cursor] === id ? { ...current, cursor } : current;
      if (current.ids[current.cursor] === id) return current;
      return { ids: [...current.ids.slice(0, current.cursor + 1), id], cursor: current.cursor + 1 };
    });
  }
  function removeVisits(ids: string[]) {
    setNavigation(current => removeFromHistory(current, ids));
  }

  const canGoBack = !(navigationBusy || (activeId ? navigation.cursor <= 0 : navigation.cursor < 0));
  const canGoForward = !(navigationBusy || navigation.cursor >= navigation.ids.length - 1);
  const historyNavRef = useRef({ activeId, navigation, selectConversation });
  historyNavRef.current = { activeId, navigation, selectConversation };
  /** Opens the thread before or after this one in the order they were visited. */
  function go(step: -1 | 1): boolean {
    if (!(step < 0 ? canGoBack : canGoForward)) return false;
    const { activeId: currentId, navigation: nav, selectConversation: select } = historyNavRef.current;
    const cursor = step < 0 && !currentId ? nav.cursor : nav.cursor + step;
    const targetId = nav.ids[cursor];
    if (targetId) void select(targetId, true, cursor);
    return Boolean(targetId);
  }
  const goRef = useRef(go);
  goRef.current = go;
  const historyNavButtons = useMemo(() => (
    <div className="menubar-history-group">
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Back"
        disabled={!canGoBack}
        title={withShortcut('Back', 'history.back')}
        onClick={() => goRef.current(-1)}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Forward"
        disabled={!canGoForward}
        title={withShortcut('Forward', 'history.forward')}
        onClick={() => goRef.current(1)}
      >
        <ArrowRight size={15} />
      </button>
    </div>
  ), [canGoBack, canGoForward, overrides]);

  return { historyNavButtons, visit, removeVisits, go };
}
