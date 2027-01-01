import { Columns2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { diffKey, FEW_FILES, markViewed, useDiffSettings, wasViewed } from '../lib/diffSettings';
import type { AttachContext } from '../lib/quotes';
import { splitDiffByFile } from '../lib/splitDiff';
import { DiffLines, diffCounts } from './DiffView';
import { Select } from './ui/Select';

interface Comparison { base?: string; bases: string[]; commits: number; diff: string; truncated?: boolean }

/** Every committed change since this branch left another one. Read-only. */
export function BranchCompare({ root, revision, onAttachContext }: { root: string; revision: string; onAttachContext?: AttachContext }) {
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
  const files = useMemo(() => splitDiffByFile(result?.diff ?? ''), [result?.diff]);
  return <section className="turn-review" aria-label="Branch comparison">
    {!!result?.bases.length && <div className="turn-edit-tools">
      <span className="compare-with">Compare with <Select label="Compare with" value={base ?? result.base ?? ''} align="start" searchable={result.bases.length > 8} onChange={setBase}
        options={result.bases.map(name => ({ value: name, label: name }))} /></span>
      <span>{result.commits} {result.commits === 1 ? 'commit' : 'commits'} · {files.length} {files.length === 1 ? 'file' : 'files'}</span>
    </div>}
    {error && <p className="editor-error" role="alert">{error}</p>}
    {!result && !error && <p role="status">Comparing branches…</p>}
    {result && !error && <>
      <p className="muted">Committed changes only. Uncommitted edits are under Changes.</p>
      {result.truncated && <p className="muted">This comparison is too large to show in full.</p>}
      {!result.bases.length ? <p role="status">There is no other branch to compare with.</p>
        : !files.length && <p role="status">No committed changes since {result.base}.</p>}
      <PatchFiles files={files} onAttachContext={onAttachContext} />
    </>}
  </section>;
}

/** The files of a change, one after the other. Large sets stay folded, so opening one never renders everything. */
export function PatchFiles({ files, onAttachContext, commit }: {
  files: { path: string; diff: string }[]; onAttachContext?: AttachContext; commit?: string;
}) {
  const settings = useDiffSettings();
  const usual = settings.files === 'open' || (settings.files === 'few' && files.length <= FEW_FILES);
  /** A new number applies the choice to every file again. */
  const [all, setAll] = useState({ open: usual, turn: 0 });
  useEffect(() => { setAll(current => ({ open: usual, turn: current.turn + 1 })); }, [usual]);
  const [viewed, setViewed] = useState(0);
  /** Undefined until someone switches it here. The settings decide until then. */
  const [split, setSplit] = useState<boolean>();
  const keys = useMemo(() => files.map(file => diffKey(file.path, file.diff)), [files]);
  // Counted again after every mark.
  const done = useMemo(() => keys.filter(wasViewed).length, [keys, viewed]);
  return <div className="patch-files">
    {files.length > 0 && <div className="patch-files-bar"><span>{done ? `${done} of ${files.length} viewed` : files.length === 1 ? '1 file' : `${files.length} files`}{onAttachContext && ' · click a line number to comment'}</span>
      <button type="button" aria-pressed={split ?? settings.layout === 'split'} onClick={() => setSplit(!(split ?? settings.layout === 'split'))}><Columns2 size={13} aria-hidden="true" /> Side by side</button>
      {files.length > 1 && <button type="button" onClick={() => setAll({ open: !all.open, turn: all.turn + 1 })}>{all.open ? 'Fold all' : 'Open all'}</button>}</div>}
    {files.map((file, index) => <PatchFile key={keys[index] + index} id={keys[index]} file={file} all={all} split={split} onViewed={() => setViewed(value => value + 1)} onAttachContext={onAttachContext} commit={commit} />)}
  </div>;
}

function PatchFile({ id, file, all, split, onViewed, onAttachContext, commit }: {
  id: string; file: { path: string; diff: string }; all: { open: boolean; turn: number }; split?: boolean; onViewed: () => void; onAttachContext?: AttachContext; commit?: string;
}) {
  const [viewed, setViewed] = useState(() => wasViewed(id));
  const [open, setOpen] = useState(all.open && !viewed);
  const turn = useRef(all.turn);
  useEffect(() => { if (turn.current !== all.turn) { turn.current = all.turn; setOpen(all.open && !wasViewed(id)); } }, [all, id]);
  const { added, removed } = useMemo(() => diffCounts(file.diff), [file.diff]);
  const cut = file.path.lastIndexOf('/') + 1;
  return <details className="patch-file" open={open} data-viewed={viewed || undefined} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="patch-path" title={file.path}>{cut > 0 && <small>{file.path.slice(0, cut)}</small>}{file.path.slice(cut)}</span>
      <span className="patch-counts">{added > 0 && <span className="diff-added">+{added}</span>} {removed > 0 && <span className="diff-removed">−{removed}</span>}</span>
      <label className="patch-viewed" onClick={event => event.stopPropagation()}><input type="checkbox" checked={viewed} onChange={event => {
        const next = event.target.checked;
        markViewed(id, next);
        setViewed(next);
        setOpen(!next);
        onViewed();
      }} /> Viewed</label></summary>
    {open && <div className="diff-viewport"><DiffLines titled path={file.path} diff={file.diff} defaultSplit={split} onAttachContext={onAttachContext} commit={commit} /></div>}
  </details>;
}
