import { fromMarkdown } from 'mdast-util-from-markdown';

export interface SourceSpan { start: number; end: number }

export interface ProtectedRange extends SourceSpan { isHtml: boolean }

type MarkdownTree = ReturnType<typeof fromMarkdown>;

/** Display math environments supported natively by KaTeX when emitted bare
 * (outside $$...$$ or \[...\]) by models. */
const DISPLAY_ENVIRONMENTS = new Set([
  'equation', 'equation*',
  'align', 'align*',
  'aligned', 'alignat', 'alignat*', 'alignedat',
  'gather', 'gather*', 'gathered',
  'CD',
  'cases', 'dcases', 'rcases',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'array', 'darray', 'split',
]);

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i--) backslashes++;
  return backslashes % 2 === 1;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9]/.test(ch);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function collectProtectedRanges(source: string): ProtectedRange[] {
  // Fast path: when no code fence/span, HTML tag, link/definition, or indented
  // code line exists, skip invoking a redundant full mdast parse.
  if (!/[`~<\[]|^(?: {4}|\t)/m.test(source)) {
    return [];
  }
  return protectedRanges(fromMarkdown(source));
}

export function protectedRanges(tree: MarkdownTree): ProtectedRange[] {
  const ranges: ProtectedRange[] = [];
  function visit(node: MarkdownTree | MarkdownTree['children'][number]): void {
    if (['code', 'inlineCode', 'html', 'link', 'image', 'definition'].includes(node.type)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        ranges.push({ start, end, isHtml: node.type === 'html' });
      }
      return;
    }
    if ('children' in node) node.children.forEach(visit);
  }
  visit(tree);
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

function findContainingRange(ranges: readonly ProtectedRange[], index: number): ProtectedRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].start <= index) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  for (let j = candidate; j >= 0; j--) {
    if (index < ranges[j].end) return ranges[j];
    // Ranges are non-overlapping AST leaves/subtrees; stop once past start.
    if (j < candidate && ranges[j].end <= ranges[candidate].start) break;
  }
  return undefined;
}

function isInsideOpaqueRange(ranges: readonly ProtectedRange[], index: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].start <= index) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  for (let j = candidate; j >= 0; j--) {
    const range = ranges[j];
    if (!range.isHtml && index < range.end) return true;
    if (j < candidate && range.end <= ranges[candidate].start) break;
  }
  return false;
}

function getLinePrefix(source: string, index: number): string {
  const lineStart = source.lastIndexOf('\n', index - 1) + 1;
  return source.slice(lineStart, index);
}

function formatBlockquoteDisplay(body: string, prefix: string): string {
  const stripped = body
    .split('\n')
    .map(line => line.replace(/^[ \t]*(?:>[ \t]*)+/, ''))
    .join('\n')
    .trim();
  const lines = stripped.split('\n').map(line => `${prefix}${line}`).join('\n');
  return `$$\n${lines}\n${prefix}$$`;
}

function findMatchingEnvEnd(
  source: string,
  from: number,
  env: string,
  ranges: readonly ProtectedRange[],
): number {
  const beginTag = `\\begin{${env}}`;
  const endTag = `\\end{${env}}`;
  let depth = 1;
  let pos = from;
  while (pos < source.length) {
    if (isInsideOpaqueRange(ranges, pos)) return -1;
    const nextBegin = source.indexOf(beginTag, pos);
    const nextEnd = source.indexOf(endTag, pos);
    if (nextEnd === -1) return -1;
    if (nextBegin !== -1 && nextBegin < nextEnd && !isEscaped(source, nextBegin)) {
      if (isInsideOpaqueRange(ranges, nextBegin)) return -1;
      depth++;
      pos = nextBegin + beginTag.length;
    } else if (!isEscaped(source, nextEnd)) {
      if (isInsideOpaqueRange(ranges, nextEnd)) return -1;
      depth--;
      pos = nextEnd + endTag.length;
      if (depth === 0) return pos;
    } else {
      pos = nextEnd + endTag.length;
    }
  }
  return -1;
}

/** Normalizes all common LaTeX math representations — $inline$, $$display$$,
 * \(inline\), \[display\], and bare \begin{env}...\end{env} — into canonical
 * remark-math $$ delimiters outside protected Markdown ranges (code, links,
 * images, definitions, and HTML tags) while keeping currency literal.
 *
 * `scan` lets a caller that already parsed the source reuse its ranges, and
 * collects where each formula sits so the caller never splits one. A formula
 * that is still open extends to the end of the source. */
export function mathMarkdown(source: string, scan?: { ranges: ProtectedRange[]; formulas: SourceSpan[] }): string {
  const firstDollar = source.indexOf('$');
  const hasPairedDollar = firstDollar !== -1 && source.indexOf('$', firstDollar + 1) !== -1;
  if (
    !hasPairedDollar &&
    !source.includes('\\(') &&
    !source.includes('\\[') &&
    !source.includes('\\begin{')
  ) {
    return source;
  }

  const ranges = scan?.ranges ?? collectProtectedRanges(source);
  const out: string[] = [];
  let i = 0;

  while (i < source.length) {
    const protectedRange = findContainingRange(ranges, i);
    if (protectedRange) {
      out.push(source.slice(i, protectedRange.end));
      i = protectedRange.end;
      continue;
    }

    // 1. Existing $$...$$ (inline or display). Scan past so inner $ or \begin{...}
    //    are never re-processed, and promote standalone single-line $$...$$ to
    //    multiline display math so remark-math renders it in display mode.
    if (source[i] === '$' && source[i + 1] === '$' && !isEscaped(source, i)) {
      let j = i + 2;
      let close = -1;
      while (j + 1 < source.length) {
        if (isInsideOpaqueRange(ranges, j)) break;
        if (source[j] === '$' && source[j + 1] === '$' && !isEscaped(source, j)) {
          close = j;
          break;
        }
        j++;
      }
      // remark-math reads an unclosed $$ line as display math up to the end.
      scan?.formulas.push({ start: i, end: close === -1 ? source.length : close + 2 });
      if (close !== -1) {
        const body = source.slice(i + 2, close);
        const before = getLinePrefix(source, i);
        const lineEnd = source.indexOf('\n', close + 2);
        const after = source.slice(close + 2, lineEnd === -1 ? source.length : lineEnd);
        if (
          !body.includes('\n') &&
          body.trim().length > 0 &&
          /^[ \t]*(?:>[ \t]*)*$/.test(before) &&
          /^[ \t]*$/.test(after)
        ) {
          out.push(`$$\n${before}${body.trim()}\n${before}$$`);
        } else {
          out.push(source.slice(i, close + 2));
        }
        i = close + 2;
        continue;
      }
      out.push('$$');
      i += 2;
      continue;
    }

    // 2. Display LaTeX \[...\]
    if (source[i] === '\\' && source[i + 1] === '[' && !isEscaped(source, i)) {
      let j = i + 2;
      let close = -1;
      while (j + 1 < source.length) {
        if (isInsideOpaqueRange(ranges, j)) break;
        if (source[j] === '\\' && source[j + 1] === ']' && !isEscaped(source, j)) {
          close = j;
          break;
        }
        j++;
      }
      // Without a close, j is the end, or the code or link that ruled it out.
      scan?.formulas.push({ start: i, end: close === -1 ? j + 1 : close + 2 });
      if (close !== -1) {
        const body = source.slice(i + 2, close);
        const before = getLinePrefix(source, i);
        if (before.includes('>') && /^[ \t]*(?:>[ \t]*)+$/.test(before)) {
          out.push(formatBlockquoteDisplay(body, before));
        } else {
          out.push(`\n$$\n${body.trim()}\n$$\n`);
        }
        i = close + 2;
        continue;
      }
    }

    // 3. Inline LaTeX \(...\)
    if (source[i] === '\\' && source[i + 1] === '(' && !isEscaped(source, i)) {
      let j = i + 2;
      let close = -1;
      while (j + 1 < source.length) {
        if (isInsideOpaqueRange(ranges, j)) break;
        if (source[j] === '\\' && source[j + 1] === ')' && !isEscaped(source, j)) {
          close = j;
          break;
        }
        j++;
      }
      scan?.formulas.push({ start: i, end: close === -1 ? j + 1 : close + 2 });
      if (close !== -1) {
        const body = source.slice(i + 2, close);
        out.push(`$$${body}$$`);
        i = close + 2;
        continue;
      }
    }

    // 4. Bare top-level LaTeX display environments \begin{env}...\end{env}
    if (source.startsWith('\\begin{', i) && !isEscaped(source, i)) {
      const envMatch = /^\\begin\{([A-Za-z]+\*?)\}/.exec(source.slice(i));
      if (envMatch && DISPLAY_ENVIRONMENTS.has(envMatch[1])) {
        const closeEnd = findMatchingEnvEnd(source, i + envMatch[0].length, envMatch[1], ranges);
        scan?.formulas.push({ start: i, end: closeEnd === -1 ? source.length : closeEnd });
        if (closeEnd !== -1) {
          const block = source.slice(i, closeEnd);
          const before = getLinePrefix(source, i);
          if (before.includes('>') && /^[ \t]*(?:>[ \t]*)+$/.test(before)) {
            out.push(formatBlockquoteDisplay(block, before));
          } else {
            out.push(`\n$$\n${block.trim()}\n$$\n`);
          }
          i = closeEnd;
          continue;
        }
      }
    }

    // 5. Currency-safe single-dollar inline math $...$
    if (
      source[i] === '$' &&
      !isEscaped(source, i) &&
      source[i + 1] !== '$' &&
      i + 1 < source.length &&
      !isWordChar(source[i - 1]) &&
      !isWhitespace(source[i + 1])
    ) {
      let j = i + 1;
      let close = -1;
      while (j < source.length) {
        if (isInsideOpaqueRange(ranges, j)) break;
        // Never match inline math across blank lines (paragraph boundaries).
        if (source[j] === '\n') {
          let k = j + 1;
          while (k < source.length && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r')) k++;
          if (source[k] === '\n') break;
        }
        if (source[j] === '$' && !isEscaped(source, j)) {
          if (source[j + 1] === '$') break;
          if (j > i + 1 && !isWhitespace(source[j - 1]) && !isDigit(source[j + 1])) {
            close = j;
          }
          // Abort on any unescaped $ that fails closing rules (e.g. "$5 and $10")
          // so currency never swallows a later math expression on the same line.
          break;
        }
        j++;
      }
      if (close !== -1) {
        const body = source.slice(i + 1, close);
        out.push(`$$${body}$$`);
        i = close + 1;
        continue;
      }
    }

    out.push(source[i]);
    i++;
  }

  return out.join('');
}
