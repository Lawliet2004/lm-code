import { Fragment, memo, useEffect, useMemo, useState } from 'react';
import { Columns2 } from 'lucide-react';
import { diffPath } from '../lib/diffPath';
import { MAX_QUOTE_CHARS, type AttachContext } from '../lib/quotes';
import { ReviewCommentForm } from './ReviewCommentForm';
import { ensureLanguageLoaded, hasLazyLanguage, HIGHLIGHT_MAX_CHARS, highlightCode, languageFromPath } from '../lib/highlight';

const PAGE_ROWS = 400;

type DiffRow = {
  language?: string;
  beforePath?: string;
  afterPath?: string;
  text: string;
  kind: 'add' | 'del' | 'hdr' | 'gap' | 'file' | '';
  oldLine: number | '';
  newLine: number | '';
};
function diffRows(diff: string, excerpt: boolean): DiffRow[] {
  let oldLine = 0, newLine = 0, oldRemaining = 0, newRemaining = 0;
  let language: string | undefined, beforePath: string | undefined, afterPath: string | undefined;
  const rows: DiffRow[] = [];
  let start = 0;
  while (start <= diff.length) {
    let end = diff.indexOf('\n', start);
    if (end === -1) end = diff.length;
    const text = diff.slice(start, end);
    start = end + 1;
    if (text.startsWith('diff ')) {
      language = beforePath = afterPath = undefined;
      oldRemaining = newRemaining = 0;
    }
    if (!oldRemaining && !newRemaining) {
      if (text.startsWith('--- ')) {
        beforePath = diffPath(text);
        afterPath = undefined;
      }
      if (text.startsWith('+++ ')) afterPath = diffPath(text);
      if (text.startsWith('--- ') || text.startsWith('+++ ')) {
        language = languageFromPath(afterPath ?? beforePath ?? '') ?? undefined;
      }
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]); oldRemaining = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]); newRemaining = Number(hunk[4] ?? 1);
      if (!excerpt) rows.push({ text, kind: 'hdr', oldLine: '', newLine: '' });
      continue;
    }
    const inHunk = oldRemaining > 0 || newRemaining > 0;
    const add = inHunk && text.startsWith('+'), del = inHunk && text.startsWith('-');
    const context = inHunk && text.startsWith(' ');
    const oldNumber = del || context ? oldLine++ : '';
    const newNumber = add || context ? newLine++ : '';
    if (del || context) oldRemaining--;
    if (add || context) newRemaining--;
    if (excerpt && !add && !del) continue;
    rows.push({ language, beforePath, afterPath,
      text: excerpt && text.length > 240 ? `${text.slice(0, 240)}…` : text,
      kind: add ? 'add' : del ? 'del' : '', oldLine: oldNumber, newLine: newNumber });
    if (excerpt && rows.length >= 12) break;
  }
  return rows;
}

/** The same change for a reader who already knows which file it is: no file
 * headers, and a count of what lies between two parts instead of `@@` lines. */
function compactRows(rows: DiffRow[]): DiffRow[] {
  const files = new Set(rows.flatMap(row => row.oldLine !== '' || row.newLine !== '' ? [row.afterPath ?? row.beforePath] : []));
  const plain = { oldLine: '', newLine: '' } as const;
  const compact: DiffRow[] = [];
  let file: string | undefined, next = 1, started = false;
  for (const row of rows) {
    if (row.kind === 'hdr') { started = true; continue; }
    if (row.oldLine === '' && row.newLine === '') continue;
    const path = row.afterPath ?? row.beforePath;
    if (files.size > 1 && path !== file) {
      compact.push({ ...plain, kind: 'file', text: path ?? '' });
      next = 1;
    } else if (started && compact.length) {
      const hidden = Number(row.newLine || row.oldLine) - next;
      compact.push({ ...plain, kind: 'gap', text: hidden > 0 ? `${hidden} unchanged ${hidden === 1 ? 'line' : 'lines'}` : '' });
    }
    file = path;
    started = false;
    compact.push(row);
    if (row.newLine !== '') next = row.newLine + 1;
  }
  return compact;
}

/** Align each deletion run with its following additions within the same hunk. */
type RowPair = { before?: DiffRow; after?: DiffRow };
function pairRows(rows: DiffRow[]) {
  const pairs: RowPair[] = [];
  for (let i = 0; i < rows.length;) {
    const start = i;
    while (rows[i]?.kind === 'del') i++;
    const middle = i;
    while (rows[i]?.kind === 'add') i++;
    if (i === start) {
      const row = rows[i++];
      pairs.push(row.oldLine === '' ? { before: row } : { before: row, after: row });
      continue;
    }
    for (let j = 0; j < Math.max(middle - start, i - middle); j++) {
      pairs.push({ before: start + j < middle ? rows[start + j] : undefined, after: middle + j < i ? rows[middle + j] : undefined });
    }
  }
  return pairs;
}

type Change = { from: number; to: number };

// Compare paired lines before folding or clipping the preview. Never compare
// across hunks. Keep insertions and deletions at Unicode character boundaries.
function inlineChanges(rows: DiffRow[]) {
  const changes = new Map<DiffRow, Change>();
  for (const { before, after } of pairRows(rows)) {
    if (before?.kind !== 'del' || after?.kind !== 'add') continue;
    const a = Array.from(before.text.slice(1)), b = Array.from(after.text.slice(1));
    let left = 0, right = 0;
    const size = Math.min(a.length, b.length);
    while (left < size && a[left] === b[left]) left++;
    while (right < size - left && a[a.length - right - 1] === b[b.length - right - 1]) right++;
    if (!left && !right) continue;
    for (const [row, chars] of [[before, a], [after, b]] as const) {
      if (chars.length > left + right) changes.set(row, { from: left, to: chars.length - right });
    }
  }
  return changes;
}

// Highlight.js returns escaped text with nested syntax spans. Only insert fixed
// markup into text runs, counting each escaped entity as one source character.
function emphasize(html: string, change?: Change) {
  if (!change) return html;
  let offset = 0;
  return html.replace(/<[^>]*>|[^<]+/g, run => {
    if (run.startsWith('<')) return run;
    const units = run.match(/&(?:#\d+|#x[\da-f]+|\w+);|./giu) ?? [];
    const from = Math.max(0, change.from - offset);
    const to = Math.min(units.length, change.to - offset);
    offset += units.length;
    if (from >= to) return run;
    return units.slice(0, from).join('') + '<mark>' + units.slice(from, to).join('') + '</mark>' + units.slice(to).join('');
  });
}

/** One diff surface, with real source coordinates and safe syntax highlighting.
 * The source +/- markers remain visible so meaning never depends on color. */
export const DiffLines = memo(function DiffLines({ diff: latest, path, excerpt = false, compact = false, defaultSplit = false, onAttachContext, commit }: {
  diff: string; path?: string; excerpt?: boolean; defaultSplit?: boolean; onAttachContext?: AttachContext; commit?: string;
  /** Inside a step that names the file. The caller owns the layout switch. */
  compact?: boolean;
}) {
  // Keep a review anchored to the exact source the user saw during a background Git refresh.
  const [comment, setComment] = useState<{ index: number; source: string; snapshot: string; button: HTMLButtonElement }>();
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timeout = setTimeout(() => setAdded(false), 2400);
    return () => clearTimeout(timeout);
  }, [added]);
  const diff = comment?.snapshot ?? latest;
  const rows = useMemo(() => compact ? compactRows(diffRows(diff, excerpt)) : diffRows(diff, excerpt), [diff, excerpt, compact]);
  const [limit, setLimit] = useState(PAGE_ROWS);
  useEffect(() => { setLimit(PAGE_ROWS); }, [diff]);
  const changes = useMemo(() => diff.length <= HIGHLIGHT_MAX_CHARS ? inlineChanges(rows) : new Map<DiffRow, Change>(), [rows, diff.length]);
  const [split, setSplit] = useState(defaultSplit);
  useEffect(() => { setSplit(defaultSplit); }, [defaultSplit]);
  const display = useMemo<RowPair[]>(() => split ? pairRows(rows) : rows.map(before => ({ before })), [rows, split]);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const regions = useMemo(() => {
    const regions = new Map<number, number>();
    for (let index = 0; index < display.length;) {
      const start = index;
      while (index < display.length) {
        const row = display[index].before;
        if (!row || row.oldLine === '' || row.newLine === '') break;
        index++;
      }
      if (index - start > 8) regions.set(start + 3, index - 3);
      if (index === start) index++;
    }
    return regions;
  }, [display]);
  const page = useMemo(() => {
    const indices: number[] = [];
    const visible = new Set<DiffRow>();
    let index = 0;
    while (index < display.length && visible.size < limit) {
      indices.push(index);
      const end = regions.get(index);
      if (end !== undefined && !expanded.has(index)) {
        index = end;
        continue;
      }
      const { before, after } = display[index++];
      if (before) visible.add(before);
      if (after) visible.add(after);
    }
    return { indices, visible, hasMore: index < display.length };
  }, [display, regions, expanded, limit]);
  const fallbackLanguage = languageFromPath(path ?? '');
  const canHighlight = diff.length <= HIGHLIGHT_MAX_CHARS;
  const [grammarVersion, refreshGrammars] = useState(0);
  useEffect(() => {
    if (!canHighlight) return;
    const languages = [...new Set(Array.from(page.visible, row => row.language ?? fallbackLanguage))].filter(hasLazyLanguage);
    if (!languages.length) return;
    let active = true;
    void Promise.all(languages.map(ensureLanguageLoaded)).then(() => {
      if (active) refreshGrammars(n => n + 1);
    });
    return () => { active = false; };
  }, [page, fallbackLanguage, canHighlight]);
  const highlightedLines = useMemo(() => {
    const map = new Map<DiffRow, string>();
    if (!canHighlight) return map;
    for (const row of page.visible) {
      const code = row.oldLine !== '' || row.newLine !== '';
      const language = row.language ?? fallbackLanguage;
      if (!code || (!language && !changes.has(row))) continue;
      map.set(row, emphasize(highlightCode(row.text.slice(1), language, { cache: false }).html, changes.get(row)));
    }
    return map;
  }, [page, changes, fallbackLanguage, canHighlight, grammarVersion]);
  function gutter(row: DiffRow, index: number, side: 'before' | 'after') {
    const number = side === 'before' ? row.oldLine : row.newLine;
    const file = (side === 'before' ? row.beforePath : row.afterPath) ?? path;
    if (!onAttachContext || !file || !number || excerpt) {
      return <span className="diff-gutter" aria-hidden="true">{number}</span>;
    }
    const location = `${file}:${number} (${side}${commit ? ` · ${commit}` : ''})`;
    return <button type="button" className="diff-gutter comment-line" aria-label={`Comment on ${location}`}
      title={`Comment on ${location}`} disabled={Boolean(comment)} onClick={event => {
        const source = `${location}\n${row.text}`;
        setAdded(false);
        setComment({ index, snapshot: diff, button: event.currentTarget,
          source: source.length > MAX_QUOTE_CHARS ? `${source.slice(0, MAX_QUOTE_CHARS - 1)}…` : source });
      }}>{number}</button>;
  }
  function closeComment() {
    setComment(undefined);
    if (comment) requestAnimationFrame(() => comment.button.focus({ preventScroll: true }));
  }
  function renderLine(index: number, row?: DiffRow, side?: 'before' | 'after') {
    if (!row) return <div className="diff-spacer" aria-hidden="true" />;
    if (row.kind === 'gap' || row.kind === 'file') return <div className={`diff-${row.kind}`}>{row.text}</div>;
    const html = highlightedLines.get(row);
    return <div className={`diff-line${row.kind ? ` ${row.kind}` : ''}`}>
      {compact && !side ? gutter(row, index, row.newLine === '' ? 'before' : 'after') : <>
        {side !== 'after' && gutter(row, index, 'before')}
        {side !== 'before' && gutter(row, index, 'after')}
      </>}
      <span className="diff-content">{row.oldLine === '' && row.newLine === '' ? row.text : <>
        <span className="diff-sign">{row.text[0]}</span>
        {html !== undefined ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{row.text.slice(1)}</span>}
      </>}</span>
    </div>;
  }
  const canSplit = !excerpt && !compact && rows.some(row => row.kind === 'add' || row.kind === 'del');

  return <pre className="tool-diff diff-lines" data-compact={compact || undefined} tabIndex={excerpt ? undefined : 0} aria-label={excerpt ? 'File changes excerpt' : 'File changes'}>
    {canSplit && <div className="diff-layout">
      {onAttachContext && (added ? <span role="status">Added to chat draft</span>
        : <span>Click a line number to comment</span>)}
      {split && !onAttachContext && <span>Before / After</span>}
      <button type="button" disabled={Boolean(comment)} aria-pressed={split} onClick={() => setSplit(value => !value)}>
        <Columns2 size={14} aria-hidden="true" /> Side by side
      </button>
    </div>}
    {page.indices.map(idx => {
      const { before, after } = display[idx];
      const regionEnd = regions.get(idx);
      const isExpanded = expanded.has(idx);
      return <Fragment key={idx}>
        {regionEnd !== undefined && <div className="diff-context-control"><button type="button" aria-expanded={isExpanded} disabled={Boolean(comment)} onClick={() => setExpanded(current => {
          const next = new Set(current);
          if (next.has(idx)) next.delete(idx); else next.add(idx);
          return next;
        })}>{isExpanded ? 'Collapse unchanged lines' : `Show ${regionEnd - idx} unchanged lines`}</button></div>}
        {(regionEnd === undefined || isExpanded) && (split && (after || before?.kind === 'del')
          ? <div className="diff-pair">{renderLine(idx, before, 'before')}{renderLine(idx, after, 'after')}</div>
          : renderLine(idx, before))}
        {comment?.index === idx && onAttachContext && <ReviewCommentForm source={comment.source}
          changed={comment.snapshot !== latest} onCancel={closeComment} onSave={value => {
            const issue = onAttachContext(comment.source, value);
            if (issue) return issue;
            closeComment();
            setAdded(true);
          }} />}
      </Fragment>;
    })}
    {page.hasMore && <div className="diff-context-control"><button type="button"
      onClick={() => setLimit(current => current + PAGE_ROWS)}>Show more changes</button></div>}
  </pre>;
});

export { diffCounts } from '../lib/diffCounts';

export function DiffCounts({ added, removed }: { added: number; removed: number }) {
  return <span className="trace-diff-counts">
    {added > 0 && <span className="diff-added">+{added}</span>}
    {removed > 0 && <span className="diff-removed">−{removed}</span>}
  </span>;
}
