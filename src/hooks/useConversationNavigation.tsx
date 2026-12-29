import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { removeFromHistory } from '../lib/conversationHistory';

/** Commit a visit only after the selected conversation finishes loading. */
export function useConversationNavigation(
  activeId: string | null,
  navigationBusy: boolean,
  selectConversation: (id: string, fromHistory: boolean, cursor: number) => Promise<void>,
) {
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
  const historyNavButtons = useMemo(() => (
    <div className="menubar-history-group">
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Back"
        disabled={!canGoBack}
        onClick={() => {
          const { activeId: currentId, navigation: nav, selectConversation: select } = historyNavRef.current;
          const cursor = currentId ? nav.cursor - 1 : nav.cursor;
          const targetId = nav.ids[cursor];
          if (targetId) void select(targetId, true, cursor);
        }}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        className="icon-button menubar-nav-btn"
        aria-label="Forward"
        disabled={!canGoForward}
        onClick={() => {
          const { navigation: nav, selectConversation: select } = historyNavRef.current;
          const cursor = nav.cursor + 1;
          const targetId = nav.ids[cursor];
          if (targetId) void select(targetId, true, cursor);
        }}
      >
        <ArrowRight size={15} />
      </button>
    </div>
  ), [canGoBack, canGoForward]);

  return { historyNavButtons, visit, removeVisits };
}
