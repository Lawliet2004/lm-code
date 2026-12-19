import { Fragment, useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { TraceIcon } from './TraceIcon';
import { ScreenshotPreview } from './ScreenshotPreview';
import { imageArtifactIds, toolFailed, toolKindOf, toolRecord, toolRowKey } from '../lib/toolActivity';
import type { Message } from '../lib/types';

const actions = {
  read: ['read', 'file'],
  image: ['viewed', 'image'],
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
  const kind = toolKindOf(request.name, request.arguments, data);
  if (!['streaming', 'complete'].includes(message.status) || !request.name ||
    toolFailed(record) || request.decision === 'pending' || request.decision === 'denied' ||
    (exit != null && exit !== 0) || process.error || result.status === 'partial' ||
    (message.status === 'complete' && processId && !state && exit == null) ||
    (message.status === 'complete' && state && !['success', 'completed', 'exited', 'committed', 'ok'].includes(state)) ||
    result._truncated || result._artifactId || (kind !== 'image' && result._screenshotArtifactIds?.length) || result.artifacts?.length ||
    result.artifactErrors?.length || ['get_weather', 'weather'].includes(request.name)) return;
  if (kind in actions) return kind as Action;
}

function describe(kind: Action, count: number, tools: Message[]) {
  if (kind === 'edit') return 'Edited files';
  if (kind === 'command') {
    const labels = tools.map(tool => {
      const args = toolRecord(tool).request?.arguments;
      return args?.toolSummary ?? args?.description ?? args?.Description;
    });
    const title = labels[0];
    if (typeof title === 'string' && title.trim() && title.length <= 100 && labels.every(label => label === title)) return title;
  }
  const [verb, noun, plural] = actions[kind];
  return `${verb.charAt(0).toUpperCase() + verb.slice(1)} ${count} ${count === 1 ? noun : plural ?? noun + 's'}`;
}

/** Keep the same children mounted from execution through inspection. A user
 * examining a live log keeps their place when the answer arrives. */
export function ActivityBatch({ tools, kind, settled, renderTool, onInspect }: {
  onInspect?: () => void;
  tools: Message[]; kind?: Action; settled: boolean; renderTool: (message: Message) => ReactNode;
}) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  const [startedLive] = useState(() => !settled && Boolean(kind));
  const images = kind === 'image' ? tools.flatMap(tool => {
    const path = toolRecord(tool).request?.arguments?.path;
    return imageArtifactIds(tool).map(id => ({ id, conversationId: tool.conversationId, name: typeof path === 'string' ? path : undefined }));
  }) : [];
  const gallery = images.length > 0 && tools.every(tool => imageArtifactIds(tool).length > 0);
  const canFold = settled && kind !== undefined && (tools.length > 1 || gallery);
  const open = !canFold || pinned;
  const [inspected, setInspected] = useState(open);
  const rows = (open || inspected) && tools.map(tool => <Fragment key={toolRowKey(tool)}>{renderTool(tool)}</Fragment>);
  return <div className="activity-batch" data-grouped={canFold} data-settled={settled} data-started-live={startedLive}>
    <div className="activity-fold activity-heading" data-open={canFold}>
      <div>{canFold && <button type="button" className="activity-batch-toggle"
        aria-controls={id} aria-expanded={open} onClick={() => { onInspect?.(); setInspected(true); setPinned(!open); }}>
        <TraceIcon kind={kind} size={16} />
        <span>{describe(kind, gallery ? images.length : tools.length, tools)}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>}</div>
    </div>
    <div className="activity-fold" data-open={open} inert={!open} id={id}
      onFocusCapture={() => { onInspect?.(); setPinned(true); }}
      onClickCapture={event => {
        if ((event.target as Element).closest('summary')) { onInspect?.(); setPinned(true); }
      }}>
      <div className="activity-steps">
        {canFold && gallery ? <>
          {open && <div className="activity-image-strip">
            {images.map((image, index) => <ScreenshotPreview key={index} {...image} thumbnail name={image.name || `Image ${index + 1}`} />)}
          </div>}
          <details className="activity-image-details"><summary>Tool details</summary>{rows}</details>
        </> : rows}
      </div>
    </div>
  </div>;
}
