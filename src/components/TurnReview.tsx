import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ChangeKind } from '../lib/fileChange';
import { readGitPreferences } from '../lib/gitPreferences';
import type { AttachContext } from '../lib/quotes';
import { splitDiffByFile } from '../lib/splitDiff';
import type { TurnTree } from '../lib/types';
import { PatchFiles } from './BranchCompare';
import { DiffLines } from './DiffView';

export interface TurnEdit {
  path: string;
  openPath: string;
  kind: ChangeKind;
  diffs: { id: string; diff: string; toolId?: string }[];
  missingToolIds?: string[];
  missing: number;
  added: number;
  removed: number;
}
export interface TurnReviewData {
  conversationId: string;
  turnId: string;
  files: TurnEdit[];
}

export function TurnReview({ turn, onLive, onAttachContext, onSource }: {
  turn: TurnReviewData;
  onLive: () => void;
  onSource?: (turnId: string, toolId: string) => void;
  onAttachContext?: AttachContext;
}) {
  const [filter, setFilter] = useState('');
  // A shell-only or interrupted turn may have no recorded edit to show.
  const [whole, setWhole] = useState(nativeAvailable && !turn.files.length);
  const query = filter.trim().toLowerCase();
  const files = turn.files.filter(file => file.path.toLowerCase().includes(query)
    || file.diffs.some(patch => patch.diff.toLowerCase().includes(query)));
  const split = readGitPreferences().diffLayout === 'split';
  return <section className="turn-review" aria-label="Turn changes">
    <header className="review-tools"><strong>This turn</strong>
      {nativeAvailable && <button className="secondary" aria-pressed={whole} onClick={() => setWhole(!whole)}>Whole checkout</button>}
      <button className="secondary" onClick={onLive}>Workspace changes</button>
    </header>
    {whole ? <WholeCheckout turn={turn} split={split} onAttachContext={onAttachContext} /> : <>
    <p className="muted">Recorded edits only. Counts include repeated edits and may omit changes made in a shell.</p>
    <input type="search" aria-label="Filter turn changes" placeholder="Filter by file or patch text" value={filter} onChange={e => setFilter(e.target.value)} />
    {!files.length && <p role="status">No matching changes</p>}
    {files.map(file => <details key={file.path} open>
      <summary>{file.path} · {file.kind} {file.diffs.length > 0 && <>
        <span className="diff-added">+{file.added}</span> <span className="diff-removed">−{file.removed}</span>
      </>}</summary>
      {file.missing > 0 && <p className="muted">Missing line diff for {file.missing} recorded {file.missing === 1 ? 'edit' : 'edits'}.</p>}
      {onSource && file.missingToolIds?.map((id, i) => <button type="button" className="secondary"
        key={i} onClick={() => onSource(turn.turnId, id)}>Show edit without patch {i + 1} in chat</button>)}
      {file.diffs.map((patch, i) => <div key={patch.id} className="diff-viewport">
        <div className="turn-edit-tools">
          {file.diffs.length > 1 && <small>Edit {i + 1} of {file.diffs.length}</small>}
          {onSource && patch.toolId && <button type="button" className="secondary"
            aria-label={`Show edit ${i + 1} of ${file.path} in chat`}
            onClick={() => onSource(turn.turnId, patch.toolId!)}>Show in chat</button>}
        </div>
        <DiffLines path={file.openPath} diff={patch.diff} defaultSplit={split} onAttachContext={onAttachContext} />
      </div>)}
    </details>)}
    </>}
  </section>;
}

function WholeCheckout({ turn, split, onAttachContext }: { turn: TurnReviewData; split: boolean; onAttachContext?: AttachContext }) {
  const [tree, setTree] = useState<TurnTree>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    api.turnTreeChanges(turn.conversationId, turn.turnId).then(value => { if (active) setTree(value); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [turn.conversationId, turn.turnId, retry]);
  if (error) return <p role="alert">{error} <button className="secondary" onClick={() => setRetry(retry + 1)}>Retry</button></p>;
  if (!tree) return <p role="status">Comparing the checkout…</p>;
  if (tree.status === 'unavailable') return <p role="status">
    No checkout comparison is available for this turn. {tree.problem ?? 'Comparisons are recorded for Git projects and kept for 30 days after the thread was last used.'}
  </p>;
  const files = splitDiffByFile(tree.diff);
  return <>
    <p className="muted">{tree.status === 'open'
      ? 'This turn never recorded its end. The comparison runs from its start to the checkout as it is now, so it includes later edits.'
      : 'Everything that changed while this turn ran, including shell commands and your own edits. Ignored files are left out.'}</p>
    {tree.overlap && <p role="status">Another thread worked in this checkout at the same time. Some of these changes may be from that thread.</p>}
    {tree.truncated && <p className="muted">This comparison is too large to show in full.</p>}
    {!files.length && <p role="status">No files changed.</p>}
    <PatchFiles files={files} split={split} onAttachContext={onAttachContext} />
  </>;
}
