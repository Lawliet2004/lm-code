import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import type { AttachContext } from '../lib/quotes';
import { splitDiffByFile } from '../lib/splitDiff';
import { DiffLines, diffCounts } from './DiffView';

interface Comparison { base?: string; bases: string[]; commits: number; diff: string; truncated?: boolean }

/** Every committed change since this branch left another one. Read-only. */
export function BranchCompare({ root, revision, split, onAttachContext }: {
  root: string; revision: string; split: boolean; onAttachContext?: AttachContext;
}) {
  const [base, setBase] = useState<string>();
  const [result, setResult] = useState<Comparison>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.workspaceGitAction<Comparison>(root, { action: 'branchCompare', ...(base && { base }) })
      .then(value => { if (active) { setResult(value); setError(''); } })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [root, base, revision]);
  const files = splitDiffByFile(result?.diff ?? '');
  return <section className="turn-review" aria-label="Branch comparison">
    {!!result?.bases.length && <div className="turn-edit-tools">
      <label>Compare with <select value={base ?? result.base} onChange={event => setBase(event.target.value)}>
        {result.bases.map(name => <option key={name}>{name}</option>)}
      </select></label>
      <span>{result.commits} {result.commits === 1 ? 'commit' : 'commits'} · {files.length} {files.length === 1 ? 'file' : 'files'}</span>
    </div>}
    {error && <p className="editor-error" role="alert">{error}</p>}
    {!result && !error && <p role="status">Comparing branches…</p>}
    {result && !error && <>
      <p className="muted">Committed changes only. Uncommitted edits are under Changes.</p>
      {result.truncated && <p className="muted">This comparison is too large to show in full.</p>}
      {!result.bases.length ? <p role="status">There is no other branch to compare with.</p>
        : !files.length && <p role="status">No committed changes since {result.base}.</p>}
      <PatchFiles files={files} split={split} onAttachContext={onAttachContext} />
    </>}
  </section>;
}

/** Large patches stay folded, so opening a comparison never renders them all. */
export function PatchFiles({ files, split, onAttachContext }: {
  files: { path: string; diff: string }[]; split: boolean; onAttachContext?: AttachContext;
}) {
  return <>{files.map((file, index) => <PatchFile key={file.path + index} file={file} split={split}
    initial={files.length <= 8} onAttachContext={onAttachContext} />)}</>;
}

function PatchFile({ file, split, initial, onAttachContext }: {
  file: { path: string; diff: string }; split: boolean; initial: boolean; onAttachContext?: AttachContext;
}) {
  const [open, setOpen] = useState(initial);
  const { added, removed } = diffCounts(file.diff);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{file.path} <span className="diff-added">+{added}</span> <span className="diff-removed">−{removed}</span></summary>
    {open && <div className="diff-viewport">
      <DiffLines path={file.path} diff={file.diff} defaultSplit={split} onAttachContext={onAttachContext} />
    </div>}
  </details>;
}
