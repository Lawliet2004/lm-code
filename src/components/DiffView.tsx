import { Fragment, memo, useEffect, useMemo, useState } from 'react';
import { Columns2 } from 'lucide-react';
import { HIGHLIGHT_MAX_CHARS, highlightCode, languageFromPath } from '../lib/highlight';

type DiffRow = { language?: string; text: string; kind: 'add' | 'del' | 'hdr' | ''; oldLine: number | ''; newLine: number | '' };
function diffRows(diff: string): DiffRow[] {
  let oldLine = 0, newLine = 0, oldRemaining = 0, newRemaining = 0;
  let language: string | undefined;
  return diff.split('\n').map(text => {
    if (text.startsWith('diff ')) language = undefined;
    if (!oldRemaining && !newRemaining && /^(---|\+\+\+) [ab]\//.test(text)) {
      language = languageFromPath(text.slice(6).split('\t')[0]) ?? undefined;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]); oldRemaining = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]); newRemaining = Number(hunk[4] ?? 1);
      return { text, kind: 'hdr', oldLine: '', newLine: '' };
    }
    if (text.startsWith('diff ')) oldRemaining = newRemaining = 0;
    const inHunk = oldRemaining > 0 || newRemaining > 0;
    const add = inHunk && text.startsWith('+'), del = inHunk && text.startsWith('-');
    const context = inHunk && text.startsWith(' ');
    const oldNumber = del || context ? oldLine++ : '';
    const newNumber = add || context ? newLine++ : '';
    if (del || context) oldRemaining--;
    if (add || context) newRemaining--;
    return { language, text, kind: add ? 'add' : del ? 'del' : '', oldLine: oldNumber, newLine: newNumber };
  });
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
export const DiffLines = memo(function DiffLines({ diff, path, excerpt = false, defaultSplit = false }: { diff: string; path?: string; excerpt?: boolean; defaultSplit?: boolean }) {
  const source = useMemo(() => diffRows(diff), [diff]);
  const changes = useMemo(() => diff.length <= HIGHLIGHT_MAX_CHARS ? inlineChanges(source) : new Map<DiffRow, Change>(), [source, diff]);
  const rows = useMemo(() => {
    if (!excerpt) return source;
    return source.filter(row => row.kind === 'add' || row.kind === 'del').slice(0, 12)
      .map(row => row.text.length > 240 ? { ...row, text: `${row.text.slice(0, 240)}…` } : row);
  }, [source, excerpt]);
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
  const folded = useMemo(() => {
    const next = new Set<number>();
    for (const [start, end] of regions) {
      if (!expanded.has(start)) {
        for (let index = start; index < end; index++) next.add(index);
      }
    }
    return next;
  }, [regions, expanded]);
  const fallbackLanguage = languageFromPath(path ?? '');
  const canHighlight = diff.length <= HIGHLIGHT_MAX_CHARS;
  const highlightedLines = useMemo(() => {
    const map = new Map<DiffRow, string>();
    if (!canHighlight) return map;
    for (const row of rows) {
      const code = row.oldLine !== '' || row.newLine !== '';
      const language = row.language ?? fallbackLanguage;
      if (!code || (!language && !changes.has(row))) continue;
      map.set(row, emphasize(highlightCode(row.text.slice(1), language).html, changes.get(row)));
    }
    return map;
  }, [rows, changes, fallbackLanguage, canHighlight]);
  function renderLine(row?: DiffRow, side?: 'before' | 'after') {
    if (!row) return <div className="diff-spacer" aria-hidden="true" />;
    const html = highlightedLines.get(row);
    return <div className={`diff-line${row.kind ? ` ${row.kind}` : ''}`}>
      {side !== 'after' && <span className="diff-gutter" aria-hidden="true">{row.oldLine}</span>}
      {side !== 'before' && <span className="diff-gutter" aria-hidden="true">{row.newLine}</span>}
      <span className="diff-content">{html !== undefined
        ? <><span>{row.text[0]}</span><span dangerouslySetInnerHTML={{ __html: html }} /></>
        : row.text}</span>
    </div>;
  }
  const canSplit = !excerpt && rows.some(row => row.kind === 'add' || row.kind === 'del');

  return <pre className="tool-diff diff-lines" tabIndex={excerpt ? undefined : 0} aria-label={excerpt ? 'File changes excerpt' : 'File changes'}>
    {canSplit && <div className="diff-layout">
      {split && <span>Before / After</span>}
      <button type="button" aria-pressed={split} onClick={() => setSplit(value => !value)}>
        <Columns2 size={14} aria-hidden="true" /> Side by side
      </button>
    </div>}
    {display.map(({ before, after }, idx) => {
      const regionEnd = regions.get(idx);
      const isExpanded = expanded.has(idx);
      if (folded.has(idx) && regionEnd === undefined) return null;
      return <Fragment key={idx}>
        {regionEnd !== undefined && <div className="diff-context-control"><button type="button" aria-expanded={isExpanded} onClick={() => setExpanded(current => {
          const next = new Set(current);
          if (next.has(idx)) next.delete(idx); else next.add(idx);
          return next;
        })}>{isExpanded ? 'Collapse unchanged lines' : `Show ${regionEnd - idx} unchanged lines`}</button></div>}
        {!folded.has(idx) && (split && (after || before?.kind === 'del')
          ? <div className="diff-pair">{renderLine(before, 'before')}{renderLine(after, 'after')}</div>
          : renderLine(before))}
      </Fragment>;
    })}
  </pre>;
});

/** Counts recorded hunk lines, including source beginning with ++ or --. */
export function diffCounts(diff: string): { added: number; removed: number } {
  return diffRows(diff).reduce((counts, row) => ({ added: counts.added + Number(row.kind === 'add'), removed: counts.removed + Number(row.kind === 'del') }), { added: 0, removed: 0 });
}
