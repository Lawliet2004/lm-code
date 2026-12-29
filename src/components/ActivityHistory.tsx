import { memo, useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Message } from '../lib/types';
import { toolRecord, toolRowKey } from '../lib/toolActivity';
import { batchAction } from './ActivityBatch';
import { TraceIcon } from './TraceIcon';

const nouns = { read: 'read', edit: 'edit', command: 'command', search: 'search', folder: 'listing', web: 'lookup' };
type Kind = keyof typeof nouns;
type Range = { end: number; counts: Map<Kind, number>; count: number; key: string };

/** Only group consecutive, confirmed operations from one run. A reasoning
 * disclosure can travel with its call. Commentary and decisions stay in place. */
export function historyRanges(
  order: number[], tools: Map<number, Message>, thoughts: Map<number, { thinking: boolean }>,
  live: boolean, inspecting: ReadonlySet<string>,
) {
  const ranges = new Map<number, Range>();
  let rows: { index: number; kind: Kind; key: string }[] = [];
  let run: string | undefined;
  function finish(keepLatest = false) {
    // Leave the most recent operation visible as a stable live activity row.
    if (live && keepLatest) rows.pop();
    if (rows.length >= 3) {
      const counts = new Map<Kind, number>();
      for (const row of rows) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
      ranges.set(rows[0].index, { end: rows[rows.length - 1].index, counts, count: rows.length, key: rows[0].key });
    }
    rows = [];
  }
  order.forEach((seq, index) => {
    const tool = tools.get(seq);
    if (!tool) {
      if (thoughts.get(seq)?.thinking !== false || inspecting.has(String(seq))) finish(true);
      return;
    }
    const kind = tool.status === 'complete' && batchAction(tool);
    const nextRun = toolRecord(tool).request?.runId;
    if (!kind || kind === 'image' || inspecting.has(toolRowKey(tool))) {
      finish();
      return;
    }
    if (nextRun !== run) finish();
    run = nextRun;
    rows.push({ index, kind, key: toolRowKey(tool) });
  });
  finish(true);
  return ranges;
}

export const ActivityHistory = memo(function ActivityHistory({ range, renderRows }: {
  range: Range; renderRows: (limit: number) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(20);
  const [visited, setVisited] = useState(false);
  const detail = [...range.counts].map(([kind, n]) =>
    `${n} ${nouns[kind]}${n === 1 ? '' : kind === 'search' ? 'es' : 's'}`).join(' · ');
  return <div className="activity-history">
    <button type="button" className="activity-batch-toggle" aria-controls={id}
      aria-expanded={open} onClick={() => { setVisited(true); setOpen(!open); }}>
      <TraceIcon kind="explore" />
      <span className="activity-row-label" title={detail}><strong>{range.count} steps</strong> <span>{detail}</span></span>
      <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
    </button>
    <div className="activity-fold" id={id} data-open={open} inert={!open}>
      <div>{visited && <div className="activity-history-list">
        {renderRows(limit)}
        {limit < range.count && <button type="button" className="activity-history-more"
          onClick={() => setLimit(value => value + 20)}>Show {Math.min(20, range.count - limit)} more steps</button>}
      </div>}</div>
    </div>
  </div>;
});
