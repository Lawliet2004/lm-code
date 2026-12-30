import { memo, useRef, useState } from 'react';
import { ActivityRow } from './ActivityRow';
import { ThinkingIndicator } from './ActivityIndicator';
import { MarkdownView } from './MarkdownView';
import { Disclosure } from './Disclosure';
import { useElapsed } from '../hooks/useElapsed';
import { useFlow } from '../hooks/useFlow';
import { formatWorkDuration } from '../lib/workSummary';

/** Models that title their thoughts say more than a duration does. */
function topicOf(text: string): string | undefined {
  const titles = [...text.matchAll(/(?:^|\n)(?:#{1,6} +([^\n]{1,100})|\*\*([^*\n]{1,100})\*\*)(?=\s|$)/g)];
  const title = text.trimStart().match(/^(?:#{1,6} |\*\*)/) ? titles[titles.length - 1] : undefined;
  return title && (title[1] || title[2]).trim();
}

export const ReasoningDisclosure = memo(function ReasoningDisclosure({ text, active, durationMs, seq, onInspect, arriving = false }: {
  seq?: number; onInspect?: (seq: number) => void; text: string; active: boolean; durationMs?: number; arriving?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [inspected, setInspected] = useState(false);
  const flowed = useFlow(text, active && open);
  const inspectedText = useRef(text);
  if (open) inspectedText.current = flowed;
  // While reasoning streams, show elapsed seconds so a long pause reads as progress.
  const elapsed = useElapsed(active);
  // The journal reports a duration only when the whole round is over. Until then
  // use the one measured on screen, so the label settles when thinking stops.
  const started = useRef<number>(undefined);
  const watched = useRef<number>(undefined);
  if (active) started.current ??= Date.now();
  else if (started.current && watched.current === undefined) watched.current = Date.now() - started.current;
  const duration = durationMs ?? watched.current;
  const measured = duration !== undefined && Number.isFinite(duration) && duration >= 0;
  const spent = measured ? duration < 1000 ? 'Thought briefly' : `Thought for ${formatWorkDuration(duration)}` : 'Thought';
  const topic = topicOf(text);
  const time = active ? elapsed : topic && measured && duration >= 1000 ? formatWorkDuration(duration) : undefined;
  return <div className="reasoning-activity" data-active={active} data-arriving={arriving || undefined}>
    <Disclosure className="trace-thought-details" data-testid="turn-reasoning" open={open}
      onOpenChange={next => { if (seq !== undefined) onInspect?.(seq); setOpen(next); setInspected(true); }}>
      <summary className="activity-row" data-opens aria-label={active ? topic ? `Thinking: ${topic}` : 'Thinking' : topic ? `${topic} · ${spent}` : spent}>
        <ActivityRow kind="thought" live={active} verb={topic ?? (active ? 'Thinking' : spent)}
          icon={active ? <ThinkingIndicator /> : undefined}
          meta={time && <span className="activity-meta thought-elapsed">{time}</span>} opens />
      </summary>
      {(open || inspected) && <div className="trace-thought-content"><MarkdownView content={inspectedText.current} assistant streaming={active && open} /></div>}
    </Disclosure>
  </div>;
});
