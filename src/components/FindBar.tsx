import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { useFindInThread } from '../hooks/useFindInThread';

export function FindBar({ find, onClosed }: { find: ReturnType<typeof useFindInThread>; onClosed: () => void }) {
  if (!find.open) return null;
  const close = () => { find.close(); onClosed(); };
  return (
    <div className="find-bar" role="search" aria-label="Find in thread" onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.key !== 'Escape') return;
      // Escape elsewhere in the transcript stops the response.
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <Search size={14} aria-hidden="true" />
      <input ref={find.input} aria-label="Find in thread" placeholder="Find in thread" value={find.query} spellCheck={false}
        onChange={event => find.setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (event.shiftKey) find.previous(); else find.next();
        }} />
      <span className="find-bar-count" role="status" data-failed={find.failed || undefined}>{find.status}</span>
      <button type="button" className="icon-button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!find.total} onClick={find.previous}><ChevronUp size={15} /></button>
      <button type="button" className="icon-button" aria-label="Next match" title="Next match (Enter)" disabled={!find.total} onClick={find.next}><ChevronDown size={15} /></button>
      <button type="button" className="icon-button" aria-label="Close find" title="Close (Esc)" onClick={close}><X size={15} /></button>
    </div>
  );
}
