import { Fragment, useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { TraceIcon } from './TraceIcon';
import { toolFailed, toolKindOf, toolRecord, toolRowKey } from '../lib/toolActivity';
import type { Message } from '../lib/types';

const actions = {
  read: ['read', 'file'],
  folder: ['listed', 'directory', 'directories'],
  search: ['ran', 'search', 'searches'],
  command: ['ran', 'command'],
  edit: ['made', 'edit'],
  web: ['used', 'web tool'],
};
type Action = keyof typeof actions;

/** Leave decisions, partial results, independent processes and deliverables in
 * the transcript. A streaming row can join its neighbors but can never fold. */
export function batchAction(message: Message): Action | undefined {
  const record = toolRecord(message);
  const request = record.request ?? record;
  const result = record.result ?? {};
  const data = result.data ?? result;
  const process = data.process ?? data;
  const state = process.state ?? data.processState ?? data.processStatus ?? data.status;
  const exit = process.exitCode ?? data.exitCode ?? result.exitCode;
  const processId = process.id ?? data.processId ?? result.processId;
  if (!['streaming', 'complete'].includes(message.status) || !request.name ||
    toolFailed(record) || request.decision === 'pending' || request.decision === 'denied' ||
    (exit != null && exit !== 0) || process.error || result.status === 'partial' ||
    (message.status === 'complete' && processId && !state && exit == null) ||
    (message.status === 'complete' && state && !['success', 'completed', 'exited', 'committed', 'ok'].includes(state)) ||
    result._truncated || result._artifactId || result._screenshotArtifactIds?.length || result.artifacts?.length ||
    result.artifactErrors?.length || ['get_weather', 'weather'].includes(request.name)) return;
  const kind = toolKindOf(request.name, request.arguments, data);
  if (kind in actions) return kind as Action;
}

function describe(actionsTaken: Action[]) {
  const counts = new Map<Action, number>();
  for (const action of actionsTaken) counts.set(action, (counts.get(action) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => {
    const [verb, noun, plural] = actions[kind];
    return `${verb} ${count} ${count === 1 ? noun : plural ?? noun + 's'}`;
  });
  const label = parts.join(', ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Keep the same children mounted from execution through inspection. A user
 * examining a live log keeps their place when the answer arrives. */
export function ActivityBatch({ tools, actionsTaken, settled, renderTool }: {
  tools: Message[]; actionsTaken: Action[]; settled: boolean; renderTool: (message: Message) => ReactNode;
}) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  const [startedLive] = useState(() => !settled && actionsTaken.length > 0);
  const canFold = settled && actionsTaken.length > 1;
  const open = !canFold || pinned;
  const [inspected, setInspected] = useState(open);
  return <div className="activity-batch" data-grouped={canFold} data-settled={settled} data-started-live={startedLive}>
    <div className="activity-fold activity-heading" data-open={canFold}>
      <div>{canFold && <button type="button" className="activity-batch-toggle"
        aria-controls={id} aria-expanded={open} onClick={() => { setInspected(true); setPinned(!open); }}>
        <TraceIcon kind={actionsTaken.every(action => action === actionsTaken[0]) ? actionsTaken[0] : 'tool'} size={16} />
        <span>{describe(actionsTaken)}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>}</div>
    </div>
    <div className="activity-fold" data-open={open} inert={!open} id={id}
      onFocusCapture={() => setPinned(true)}
      onClickCapture={event => {
        if ((event.target as Element).closest('summary')) setPinned(true);
      }}>
      <div className="activity-steps">
        {(open || inspected) && tools.map(tool => <Fragment key={toolRowKey(tool)}>{renderTool(tool)}</Fragment>)}
      </div>
    </div>
  </div>;
}
