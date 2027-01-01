import { useState } from 'react';
import type { ReviewThread } from '../lib/types';
import { DiffLines } from './DiffView';
import { useFileReview, type PullReview } from './PullReview';
import { OptionSelect } from './ui/OptionSelect';

const sections = [
  ['Schema and migrations', 'Check existing data, compatibility and rollback behavior.'],
  ['Implementation', 'Follow the changed behavior from its inputs to its effects.'],
  ['Tests', 'Check that tests cover the changed behavior and failure cases.'],
  ['Documentation', 'Compare examples and instructions with the new behavior.'],
  ['Generated files and locks', 'Confirm these changes follow from the source edits.'],
];

export function reviewSection(path: string) {
  if (/(^|\/)(?:generated|dist|vendor|__generated__)(\/|$)|\.generated\.|\.lock$|(?:package-lock\.json|pnpm-lock\.yaml)$/i.test(path)) return 4;
  if (/(^|\/)(?:__tests__|tests?|specs?|fixtures)(\/|$)|[._-](?:test|spec)\.|(^|\/)test_/i.test(path)) return 2;
  if (/(^|\/)docs?\/|\.(mdx?|rst)$/i.test(path)) return 3;
  if (/(^|\/)(?:migrations?|schema)([./]|$)|\.(sql|prisma)$/i.test(path)) return 0;
  return 1;
}

interface FileEntry {
  path: string;
  diff: string;
  stamp: string;
}

// Derive every location from the displayed patch. Never accept a proposed
// line number from a comment, a model response or a previous PR revision.
export function PullReviewGuide({ files, viewed, toggle, head, onExplain, review, onFix }: {
  /** Prepares a chat draft. The user reads and sends it. */
  onExplain?: (path: string, hunk: string) => void;
  files: FileEntry[];
  viewed: string[];
  toggle: (file: FileEntry) => void;
  head: string;
  review: PullReview;
  onFix?: (thread: ReviewThread) => void;
}) {
  const ordered = files.map(file => ({ ...file, section: reviewSection(file.path) }))
    .sort((a, b) => a.section - b.section);
  const [index, setIndex] = useState(() => Math.max(0, ordered.findIndex(file => !viewed.includes(file.stamp))));
  const [hunk, setHunk] = useState(0);
  const file = ordered[index];
  const lines = useFileReview(review, file?.path ?? '', onFix);
  if (!file) return null;
  const hunks = file.diff.split(/^(?=@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/m);
  const [header, ...parts] = hunks;
  const seen = viewed.includes(file.stamp);
  const go = (next: number) => { setIndex(next); setHunk(0); };
  return <section className="gh-review-guide" aria-label="Guided file review">
    <div className="gh-toolbar">
      <strong>{sections[file.section][0]}</strong>
      <span className="gh-muted">File {index + 1} of {ordered.length} · {head.slice(0, 8)}</span>
    </div>
    <p>{sections[file.section][1]}</p>
    <div className="gh-toolbar">
      <OptionSelect label="Review file" value={String(index)} onChange={next => go(Number(next))}>
        {ordered.map((entry, i) => <option key={i} value={String(i)}>{`${viewed.includes(entry.stamp) ? '✓ ' : ''}${entry.path}`}</option>)}
      </OptionSelect>
      <button className="secondary" disabled={!index} onClick={() => go(index - 1)}>Previous file</button>
      <button className="secondary" disabled={index + 1 === ordered.length} onClick={() => go(index + 1)}>Next file</button>
    </div>
    <div className="gh-toolbar">
      <label><input type="checkbox" checked={seen} onChange={() => toggle(file)} /> Viewed {file.path}</label>
      {onExplain && <button className="secondary" onClick={() => onExplain(file.path, parts[hunk] ?? header)}>Draft a question about this hunk</button>}
      {parts.length > 1 && <div className="gh-toolbar-end">
        <button className="secondary" disabled={!hunk} onClick={() => setHunk(hunk - 1)}>Previous hunk</button>
        <span role="status">{hunk + 1} of {parts.length}</span>
        <button className="secondary" disabled={hunk + 1 === parts.length} onClick={() => setHunk(hunk + 1)}>Next hunk</button>
      </div>}
    </div>
    <DiffLines key={index + ':' + hunk} path={file.path} diff={header + (parts[hunk] ?? '')} review={lines} />
  </section>;
}
