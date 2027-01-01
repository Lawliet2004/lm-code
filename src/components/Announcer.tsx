import { useEffect, useRef, useState } from 'react';
import { onAnnounce } from '../lib/announcer';

const KEPT = 6;

/** The one place that speaks to screen readers about running threads. */
export function Announcer() {
  const [lines, setLines] = useState<{ id: number; text: string }[]>([]);
  const next = useRef(0);
  useEffect(() => onAnnounce(text => setLines(current => [...current.slice(1 - KEPT), { id: next.current++, text }])), []);
  return <div className="sr-only" role="log" aria-live="polite" aria-label="Thread progress">{lines.map(line => <p key={line.id}>{line.text}</p>)}</div>;
}
