import { memo, useId, useState, type ReactNode } from 'react';
import { ActivityRow } from './ActivityRow';
import { stepsSummary, type FeedBlock, type Step } from '../lib/activityFeed';
import { sameList } from '../hooks/useStableList';

const PAGE = 20;

/** The older steps of a long stretch, summed up in one row. */
export const ActivityHistory = memo(function ActivityHistory({ steps, blocks, renderBlock }: {
  steps: Step[]; blocks: FeedBlock[]; renderBlock: (block: FeedBlock) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [visited, setVisited] = useState(false);
  const shown = visited ? blocks.slice(0, limit) : [];
  return <div className="activity-history">
    <button type="button" className="activity-row activity-batch-toggle" aria-controls={id}
      aria-expanded={open} onClick={() => { setVisited(true); setOpen(!open); }}>
      <ActivityRow kind="explore" verb={stepsSummary(steps)} opens />
    </button>
    <div className="activity-fold" id={id} data-open={open} inert={!open}>
      <div>{visited && <div className="activity-history-list">
        {shown.map(block => renderBlock(block))}
        {limit < blocks.length && <button type="button" className="activity-history-more"
          onClick={() => setLimit(value => value + PAGE)}>Show {Math.min(PAGE, blocks.length - limit)} more</button>}
      </div>}</div>
    </div>
  </div>;
}, (before, after) => sameList(before.steps, after.steps) && before.blocks.length === after.blocks.length && before.renderBlock === after.renderBlock);
