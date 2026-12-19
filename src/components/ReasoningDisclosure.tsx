import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { ThinkingIndicator } from './ActivityIndicator';
import { TraceIcon } from './TraceIcon';
import { MarkdownView } from './MarkdownView';

export function ReasoningDisclosure({ text, active, durationMs, onInspect }: { onInspect?: () => void; text: string; active: boolean; durationMs?: number }) {
  const [open, setOpen] = useState(false);
  const [inspected, setInspected] = useState(false);
  const inspectedText = useRef(text);
  if (open) inspectedText.current = text;
  const measured = durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0;
  // While reasoning streams, show elapsed seconds so a long pause reads as progress.
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    setElapsedMs(0);
    const timer = setInterval(() => setElapsedMs(Date.now() - started), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const label = active ? `Thinking` : measured ? `Reasoning · ${(durationMs / 1000).toFixed(1)}s` : 'Reasoning';
  const topic = !active && text.trimStart().match(/^(?:#{1,6} +([^\n]{1,100})|\*\*([^*\n]{1,100})\*\*)(?:\s|$)/);
  const heading = topic && (topic[1] || topic[2]);
  const excerpt = !open && !heading ? text.trim() : '';
  const preview = active && excerpt.length > 160 ? `…${excerpt.slice(-160)}`
    : excerpt.length > 420 ? `${excerpt.slice(0, 420)}…` : excerpt;
  const inlinePreview = !active && !!preview;
  return <div className="reasoning-activity" data-active={active}>
    <details className="trace-thought-details" data-testid="turn-reasoning" open={open}
      onToggle={event => { setOpen(event.currentTarget.open); if (event.currentTarget.open) setInspected(true); }}>
      <summary onClick={event => { event.preventDefault(); onInspect?.(); setOpen(value => !value); setInspected(true); }} className="card-header trace-thought-pill" aria-label={active ? 'Reasoning in progress' : heading ? `${heading} · ${label}` : label}>
        {active ? <ThinkingIndicator /> : <TraceIcon kind="thought" size={15} />}
        <span className={inlinePreview ? 'sr-only' : 'trace-thought-label'}>{heading || label}</span>
        {inlinePreview && <span className="trace-thought-label reasoning-excerpt" title={label}>{preview}</span>}
        {active && elapsedMs >= 1000 && <span className="thought-elapsed">{Math.floor(elapsedMs / 1000)}s</span>}
        <ChevronRight size={14} className="trace-chevron thought-chevron" aria-hidden="true" />
      </summary>
      {(open || inspected) && <div className="trace-thought-content"><MarkdownView content={open ? text : inspectedText.current} assistant streaming={active && open} /></div>}
    </details>
    {active && excerpt && <p className="activity-excerpt reasoning-excerpt">{preview}</p>}
  </div>;
}
