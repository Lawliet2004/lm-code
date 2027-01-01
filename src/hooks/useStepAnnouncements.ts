import { useEffect, useRef } from 'react';
import type { FeedEntry } from '../lib/activityFeed';
import { announce } from '../lib/announcer';
import type { ScreenReaderAnnouncements } from '../lib/chatSettings';

const LONGEST = 400;
/** Markdown reads badly aloud. */
const spoken = (text: string) => text.replace(/```[\s\S]*?(```|$)/g, ' Code. ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>|]+/g, '').slice(0, LONGEST);

/** Reads out what a running turn writes and does, as far as the person wants to hear it. */
export function useStepAnnouncements(level: ScreenReaderAnnouncements, generating: boolean, entries: readonly FeedEntry[], settledNotes: number) {
  const known = useRef<Set<string>>(null);
  useEffect(() => {
    const first = !known.current;
    known.current ??= new Set();
    entries.forEach(entry => {
      // A note can still grow until the journal holds it, and a call until it has ended.
      const ready = entry.type === 'note' ? Number(entry.key.replace('note-', '')) < settledNotes : entry.type === 'step' && !entry.step.live;
      if (!ready || known.current!.has(entry.key)) return;
      known.current!.add(entry.key);
      if (first || !generating || level === 'status') return;
      if (entry.type === 'note') announce(spoken(entry.text));
      else if (entry.type === 'step' && level === 'everything') {
        const { words, quiet } = entry.step;
        announce([quiet ? words.done : `Failed: ${words.ask || words.done}`, words.target].filter(Boolean).join(' '));
      }
    });
  });
}
