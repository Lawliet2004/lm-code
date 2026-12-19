/**
 * Shared delimited-text parser (CSV / TSV / PSV / semicolon-delimited) with
 * delimiter auto-detection and a generous row bound for sidebar spreadsheets.
 */

export const DEFAULT_MAX_DELIMITED_ROWS = 2000;

export function detectDelimiter(text: string, pathOrMime?: string | null): string {
  const hint = (pathOrMime ?? '').toLowerCase();
  if (/\.tsv$/i.test(hint) || /^text\/tab-separated-values\b/.test(hint)) return '\t';
  if (/\.psv$/i.test(hint)) return '|';
  if (/\.csv$/i.test(hint) || /^text\/csv\b/.test(hint)) return ',';

  // Sniff the first few non-empty lines outside quotes.
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, 5);
  if (!lines.length) return ',';
  const candidates = [',', '\t', ';', '|'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    let total = 0;
    let consistent = true;
    let first = -1;
    for (const line of lines) {
      let count = 0;
      let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (quoted && line[i + 1] === '"') i += 1;
          else quoted = !quoted;
        } else if (ch === delim && !quoted) {
          count += 1;
        }
      }
      if (first === -1) first = count;
      else if (count !== first) consistent = false;
      total += count;
    }
    const score = total > 0 ? total * (consistent ? 2 : 1) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function parseDelimitedRows(
  text: string,
  delimiter = ',',
  maxRows = DEFAULT_MAX_DELIMITED_ROWS,
): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let truncated = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === delimiter && !quoted) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' && !quoted) {
      row.push(cell.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= maxRows) {
        if (i + 1 < text.length) truncated = true;
        break;
      }
    } else {
      cell += char;
    }
  }

  if ((cell || row.length) && rows.length < maxRows) {
    rows.push([...row, cell.replace(/\r$/, '')]);
  }
  return { rows, truncated };
}

export function columnIndexToLetters(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function serializeCsv(rows: string[][]): string {
  const escape = (cell: string) => {
    if (/[",\r\n]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
    return cell;
  };
  return rows.map(row => row.map(escape).join(',')).join('\n');
}
