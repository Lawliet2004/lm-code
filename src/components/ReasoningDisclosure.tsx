import { memo, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { ThinkingIndicator } from './ActivityIndicator';
import { TraceIcon } from './TraceIcon';
import { MarkdownView } from './MarkdownView';
import { Disclosure } from './Disclosure';
import { formatWorkDuration } from '../lib/workSummary';

export const ReasoningDisclosure = memo(function ReasoningDisclosure({ text, active, durationMs, seq, onInspect }: { seq?: number; onInspect?: (seq: number) => void; text: string; active: boolean; durationMs?: number }) {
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
  const label = active ? `Thinking` : measured ? `Reasoning · ${durationMs < 60_000 ? `${(durationMs / 1000).toFixed(1)}s` : formatWorkDuration(durationMs)}` : 'Reasoning';
  const topic = !active && text.trimStart().match(/^(?:#{1,6} +([^\n]{1,100})|\*\*([^*\n]{1,100})\*\*)(?:\s|$)/);
  const heading = topic && (topic[1] || topic[2]);
  const excerpt = !open && !heading ? text.trim() : '';
  const preview = active && excerpt.length > 160 ? `…${excerpt.slice(-160)}`
    : excerpt.length > 420 ? `${excerpt.slice(0, 420)}…` : excerpt;
  const inlinePreview = !active && !!preview;
  return <div className="reasoning-activity" data-active={active}>
    <Disclosure className="trace-thought-details" data-testid="turn-reasoning" open={open}
      onOpenChange={next => { if (seq !== undefined) onInspect?.(seq); setOpen(next); setInspected(true); }}>
      <summary className="card-header trace-thought-pill" aria-label={active ? 'Reasoning in progress' : heading ? `${heading} · ${label}` : label}>
        {active ? <ThinkingIndicator /> : <TraceIcon kind="thought" size={15} />}
        <span className={inlinePreview ? 'sr-only' : 'trace-thought-label'}>{heading || label}</span>
        {inlinePreview && <span className="trace-thought-label reasoning-excerpt" title={label}>{preview}</span>}
        {active && elapsedMs >= 1000 && <span className="thought-elapsed">{elapsedMs < 60_000 ? `${Math.floor(elapsedMs / 1000)}s` : formatWorkDuration(elapsedMs)}</span>}
        <ChevronRight size={14} className="trace-chevron thought-chevron" aria-hidden="true" />
      </summary>
      {(open || inspected) && <div className="trace-thought-content"><MarkdownView content={open ? text : inspectedText.current} assistant streaming={active && open} /></div>}
    </Disclosure>
    {active && excerpt && <p className="activity-excerpt reasoning-excerpt">{preview}</p>}
  </div>;
});
