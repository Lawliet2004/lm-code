import { Fragment, memo, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ActivityRow } from './ActivityRow';
import { DiffCounts, diffCounts } from './DiffView';
import { ReasoningDisclosure } from './ReasoningDisclosure';
import { ScreenshotPreview } from './ScreenshotPreview';
import { sameList } from '../hooks/useStableList';
import type { GroupKind, Step, Thought } from '../lib/activityFeed';
import { changedFiles, imageArtifactIds, toolRecord } from '../lib/toolActivity';
import { lookSummary, lookTargets } from '../lib/toolWords';
import type { Message } from '../lib/types';

/** What several edits to one file add up to. */
function editTotals(steps: Step[]) {
  const totals = { added: 0, removed: 0 };
  for (const step of steps) for (const change of changedFiles(step.message)) {
    if (!change.diff) continue;
    const counts = diffCounts(change.diff);
    totals.added += counts.added;
    totals.removed += counts.removed;
  }
  return totals;
}

const isStep = (item: Step | Thought): item is Step => 'message' in item;

/** One step, or neighbours that did the same thing, on one row.
 *
 * The first step's row is replaced in place when a second one joins, so a group
 * that is still growing never changes the height of the thread. The steps stay
 * mounted from execution through inspection, and opening one keeps it open. */
export const ActivityBatch = memo(function ActivityBatch({ searchHit, items, steps, kind, arriving = false, renderTool, onInspect, onInspectThought }: {
  searchHit?: string;
  onInspect?: (steps: Step[]) => void;
  onInspectThought?: (seq: number) => void;
  items: (Step | Thought)[];
  steps: Step[];
  kind: GroupKind;
  /** Newly added while the run is live. Anything else is simply there. */
  arriving?: boolean;
  renderTool: (message: Message) => ReactNode;
}) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  // Only a click animates. A group that forms by itself must not slide around.
  const [touched, setTouched] = useState(false);
  const live = steps.some(step => step.live);
  const images = kind === 'image' ? steps.flatMap(step => imageArtifactIds(step.message).map(artifact => {
    const path = toolRecord(step.message).request?.arguments?.path;
    return { id: artifact, conversationId: step.message.conversationId, name: typeof path === 'string' ? path : undefined };
  })) : [];
  const gallery = images.length > 0 && steps.every(step => imageArtifactIds(step.message).length > 0);
  const grouped = kind !== undefined && (steps.length > 1 || gallery);
  const reveal = !!searchHit && steps.some(step => step.message.id === searchHit);
  const open = !grouped || pinned || reveal;
  const [inspected, setInspected] = useState(open);
  useEffect(() => {
    if (reveal) { setPinned(true); setInspected(true); }
  }, [reveal, searchHit]);

  const looks = useMemo(() => grouped && kind !== 'edit' ? steps.flatMap(step => step.words.looks ?? []) : [], [grouped, kind, steps]);
  const totals = useMemo(() => grouped && kind === 'edit' ? editTotals(steps) : undefined, [grouped, kind, steps]);
  const last = steps[steps.length - 1].words;
  // A file made and then edited in one go is still a new file.
  const words = kind === 'edit' && !live && steps[0].words.done === 'Created' ? steps[0].words : last;
  const rows = (open || inspected) && items.map(item => isStep(item)
    ? <Fragment key={item.key}>{renderTool(item.message)}</Fragment>
    : <ReasoningDisclosure key={`thought-${item.index}`} seq={item.seq} onInspect={onInspectThought} text={item.text} durationMs={item.durationMs} active={false} />);
  return <div className="activity-batch" data-grouped={grouped} data-arriving={arriving || undefined}>
    {grouped && <button type="button" className="activity-row activity-batch-toggle"
      aria-controls={id} aria-expanded={open} onClick={() => { onInspect?.(steps); setTouched(true); setInspected(true); setPinned(!open); }}>
      {kind === 'edit'
        ? <ActivityRow kind="edit" live={live} verb={live ? words.live : words.done} target={words.target} opens meta={<span className="activity-meta">
          {(totals!.added > 0 || totals!.removed > 0) && <DiffCounts {...totals!} />}<span>{steps.length} edits</span></span>} />
        : <ActivityRow kind={new Set(looks.map(look => look.kind)).size > 1 ? 'explore' : last.kind} live={live}
          verb={!gallery ? lookSummary(looks, live) : images.length > 1 ? `Viewed ${images.length} images` : last.done}
          target={gallery && images.length === 1 ? last.target : undefined}
          detail={gallery ? undefined : lookTargets(looks)} opens />}
    </button>}
    <div className="activity-fold" data-open={open} data-still={!touched || undefined} inert={!open} id={id}
      onFocusCapture={() => { onInspect?.(steps); setPinned(true); }}
      onClickCapture={event => {
        if ((event.target as Element).closest('summary')) { onInspect?.(steps); setPinned(true); }
      }}>
      <div className="activity-steps">
        {grouped && gallery ? <>
          {open && <div className="activity-image-strip">
            {images.map((image, index) => <ScreenshotPreview key={index} {...image} thumbnail name={image.name || `Image ${index + 1}`} />)}
          </div>}
          <details className="activity-image-details"><summary>Tool details</summary>{rows}</details>
        </> : rows}
      </div>
    </div>
  </div>;
}, (before, after) => sameList(before.items, after.items) && before.kind === after.kind && before.arriving === after.arriving &&
  before.searchHit === after.searchHit && before.renderTool === after.renderTool && before.onInspect === after.onInspect);
