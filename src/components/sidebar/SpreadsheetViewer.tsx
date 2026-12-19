import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import type { PreviewSpreadsheetSheet } from '../../lib/api';
import { columnIndexToLetters, serializeCsv } from '../../lib/delimited';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';

const ROWS_PER_PAGE = 200;

export interface SpreadsheetViewerProps {
  title: string;
  sheets: PreviewSpreadsheetSheet[];
  /** When true, treats row 0 as the header row (ideal for CSV/TSV and headered sheets). */
  firstRowAsHeader?: boolean;
  truncated?: boolean;
  note?: string;
}

export function SpreadsheetViewer({
  title,
  sheets,
  firstRowAsHeader = true,
  truncated = false,
  note,
}: SpreadsheetViewerProps) {
  const [sheetIdx, setSheetIdx] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null);
  const [page, setPage] = useState(0);
  const { copied, copyText } = useCopyFeedback();

  const safeIdx = Math.min(sheetIdx, Math.max(0, sheets.length - 1));
  const sheet = sheets[safeIdx];
  const rawRows = sheet?.rows ?? [];

  const colCount = useMemo(() => {
    let max = sheet?.totalCols ? Math.min(sheet.totalCols, 100) : 0;
    for (const r of rawRows) {
      if (r.length > max) max = r.length;
    }
    return max;
  }, [rawRows, sheet?.totalCols]);

  const headerRow = firstRowAsHeader && rawRows.length > 0 ? rawRows[0] : null;
  const dataRows = useMemo(
    () => (firstRowAsHeader && rawRows.length > 0 ? rawRows.slice(1) : rawRows),
    [firstRowAsHeader, rawRows],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = needle
      ? dataRows.filter(row => row.some(cell => cell.toLowerCase().includes(needle)))
      : dataRows;
    if (!sort) return matched;
    const copy = matched.slice();
    copy.sort((a, b) => {
      const av = a[sort.col] ?? '';
      const bv = b[sort.col] ?? '';
      const an = Number(av);
      const bn = Number(bv);
      const bothNum = av.trim() !== '' && bv.trim() !== '' && Number.isFinite(an) && Number.isFinite(bn);
      const cmp = bothNum ? an - bn : av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
      return sort.dir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [dataRows, query, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / ROWS_PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleRows = filtered.slice(safePage * ROWS_PER_PAGE, (safePage + 1) * ROWS_PER_PAGE);

  const toggleSort = (col: number) => {
    setPage(0);
    setSort(prev => {
      if (!prev || prev.col !== col) return { col, dir: 'asc' };
      if (prev.dir === 'asc') return { col, dir: 'desc' };
      return null;
    });
  };

  if (!sheet || rawRows.length === 0) {
    return (
      <div className="sidebar-doc-empty">
        <p>This sheet is empty.</p>
      </div>
    );
  }

  const colIndices = Array.from({ length: colCount }, (_, i) => i);

  return (
    <div className="sidebar-spreadsheet">
      <div className="sidebar-sheet-controls">
        {sheets.length > 1 && (
          <div className="sidebar-sheet-tabs" role="tablist" aria-label={`${title} sheets`}>
            {sheets.map((s, idx) => (
              <button
                key={`${s.name}-${idx}`}
                type="button"
                role="tab"
                aria-selected={idx === safeIdx}
                className={idx === safeIdx ? 'active' : ''}
                onClick={() => {
                  setSheetIdx(idx);
                  setQuery('');
                  setSort(null);
                  setPage(0);
                }}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        <label className="sidebar-sheet-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder="Filter rows…"
            aria-label={`Filter ${sheet.name} rows`}
            onChange={e => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <button
          type="button"
          className="icon-button"
          title="Copy visible sheet as CSV"
          aria-label="Copy sheet as CSV"
          onClick={() => void copyText('csv', serializeCsv(headerRow ? [headerRow, ...filtered] : filtered))}
        >
          {copied === 'csv' ? <Check size={14} className="text-success" /> : <Copy size={14} />}
        </button>
      </div>

      {note && <p className="sidebar-doc-meta sidebar-sheet-note">{note}</p>}

      <div className="artifact-table sidebar-doc-table sidebar-sheet-grid" tabIndex={0} role="region" aria-label={`${title} table`}>
        <table>
          <thead>
            {headerRow ? (
              <tr>
                <th className="sidebar-row-num" scope="col" aria-label="Row number">#</th>
                {colIndices.map(ci => {
                  const label = headerRow[ci] || columnIndexToLetters(ci);
                  const activeDir = sort?.col === ci ? sort.dir : null;
                  return (
                    <th key={ci} scope="col" aria-sort={activeDir === 'asc' ? 'ascending' : activeDir === 'desc' ? 'descending' : 'none'}>
                      <button type="button" className="sidebar-col-sort" onClick={() => toggleSort(ci)} aria-label={`Sort by ${label}`} title={`Sort by ${label}`}>
                        <span className="sidebar-col-letter">{columnIndexToLetters(ci)}</span>
                        <span className="sidebar-col-title">{label}</span>
                        {activeDir === 'asc' ? <ArrowUp size={11} /> : activeDir === 'desc' ? <ArrowDown size={11} /> : <ArrowUpDown size={11} className="is-idle" />}
                      </button>
                    </th>
                  );
                })}
              </tr>
            ) : (
              <tr>
                <th className="sidebar-row-num" scope="col" aria-label="Row number">#</th>
                {colIndices.map(ci => (
                  <th key={ci} scope="col">{columnIndexToLetters(ci)}</th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {visibleRows.map((row, ri) => (
              <tr key={safePage * ROWS_PER_PAGE + ri}>
                <td className="sidebar-row-num">{safePage * ROWS_PER_PAGE + ri + 1}</td>
                {colIndices.map(ci => (
                  <td key={ci}>{row[ci] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="sidebar-sheet-footer">
        <span>
          {filtered.length.toLocaleString()} {filtered.length === 1 ? 'row' : 'rows'}
          {query.trim() ? ` matching "${query.trim()}"` : ''}
          {' · '}
          {colCount} {colCount === 1 ? 'col' : 'cols'}
          {(sheet.truncated || truncated) ? ` (truncated from ${sheet.totalRows.toLocaleString()} rows)` : ''}
        </span>
        {pageCount > 1 && (
          <div className="sidebar-pdf-pager sidebar-inline-pager">
            <button type="button" className="icon-button" aria-label="Previous rows" disabled={safePage <= 0} onClick={() => setPage(p => Math.max(0, p - 1))}>
              <ChevronLeft size={13} />
            </button>
            <span>Page {safePage + 1} / {pageCount}</span>
            <button type="button" className="icon-button" aria-label="Next rows" disabled={safePage >= pageCount - 1} onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}>
              <ChevronRight size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
