import { fromMarkdown } from 'mdast-util-from-markdown';

export interface MarkdownBlock { offset: number; content: string; stable: boolean }

/** Boundaries only: rendering still uses the single react-markdown pipeline.
 * Keep two trailing CommonMark blocks mutable, and commit only at blank-line
 * boundaries. Document-wide constructs fall back to a single block so appended
 * definitions, footnotes, HTML and math can still change earlier content. */
/** Strip fenced code blocks and inline code spans in a single linear pass so
 * generics (`Array<string>`), HTML examples, or `$foo` inside code never defeat
 * incremental block caching. Unclosed trailing fences consume to EOF. */
function stripCodeForDocCheck(source: string): string {
  if (!source.includes('`') && !source.includes('~')) return source;
  let out = '';
  let i = 0;
  let atLineStart = true;
  while (i < source.length) {
    if (atLineStart) {
      let lead = i;
      while (lead < source.length && lead - i < 3 && source[lead] === ' ') lead++;
      const ch = source[lead];
      if (ch === '`' || ch === '~') {
        let count = 0;
        while (lead + count < source.length && source[lead + count] === ch) count++;
        if (count >= 3) {
          let cursor = source.indexOf('\n', lead + count);
          if (cursor === -1) return out;
          cursor++;
          if (cursor >= source.length) return out;
          while (cursor < source.length) {
            let lineEnd = source.indexOf('\n', cursor);
            if (lineEnd === -1) lineEnd = source.length;
            let fStart = cursor;
            while (fStart < lineEnd && fStart - cursor < 3 && source[fStart] === ' ') fStart++;
            let fCount = 0;
            while (fStart + fCount < lineEnd && source[fStart + fCount] === ch) fCount++;
            let rest = fStart + fCount;
            while (rest < lineEnd && (source[rest] === ' ' || source[rest] === '\t' || source[rest] === '\r')) rest++;
            i = lineEnd < source.length ? lineEnd + 1 : source.length;
            if (fCount >= count && rest === lineEnd) break;
            cursor = i;
          }
          atLineStart = true;
          out += '\n';
          continue;
        }
      }
    }
    const ch = source[i];
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < source.length && source[i + ticks] === '`') ticks++;
      let close = i + ticks;
      let found = -1;
      while (close < source.length) {
        if (source[close] === '`') {
          let cTicks = 0;
          while (close + cTicks < source.length && source[close + cTicks] === '`') cTicks++;
          if (cTicks === ticks) { found = close + cTicks; break; }
          close += cTicks;
        } else {
          close++;
        }
      }
      if (found !== -1) {
        i = found;
        atLineStart = false;
        out += ' ';
        continue;
      }
      out += source.slice(i, i + ticks);
      i += ticks;
      atLineStart = false;
      continue;
    }
    out += ch;
    atLineStart = ch === '\n';
    i++;
  }
  return out;
}

export class MarkdownBlockBuffer {
  private source = '';
  private stable: MarkdownBlock[] = [];
  private offset = 0;
  parsedCharacters = 0;

  update(source: string): MarkdownBlock[] {
    if (!source.startsWith(this.source)) { this.stable = []; this.offset = 0; }
    this.source = source;
    // Labels may contain newlines and escaped closing brackets. Check outside
    // code spans/fences so TypeScript generics or code examples keep incremental caching.
    const prose = stripCodeForDocCheck(source);
    if ((prose.includes('[') && prose.includes(']:')) || /\[\^|\$\$|\\[([]|\\begin\{|<[A-Za-z!/]/.test(prose)) {
      this.stable = []; this.offset = 0;
      return [{ offset: 0, content: source, stable: false }];
    }
    const tail = source.slice(this.offset);
    this.parsedCharacters += tail.length;
    const nodes = fromMarkdown(tail).children;
    // Render each known blank-line block immediately, with stable offset keys.
    // Only the safe prefix enters the cache; the two trailing AST blocks are
    // rechecked for continuation/setext/list changes on the next append.
    const boundaries: { end: number; stable: boolean }[] = [];
    for (let index = 0; index < nodes.length - 1; index++) {
      const end = nodes[index].position?.end.offset;
      const next = nodes[index + 1].position?.start.offset;
      if (end !== undefined && next !== undefined && /\r?\n[\t ]*\r?\n/.test(tail.slice(end, next))) boundaries.push({ end: next, stable: index < nodes.length - 2 });
    }
    const result = [...this.stable];
    let consumed = 0, committed = 0;
    for (const boundary of boundaries) {
      const block = { offset: this.offset + consumed, content: tail.slice(consumed, boundary.end), stable: boundary.stable };
      result.push(block);
      if (boundary.stable) { this.stable.push(block); committed = boundary.end; }
      consumed = boundary.end;
    }
    result.push({ offset: this.offset + consumed, content: tail.slice(consumed), stable: false });
    this.offset += committed;
    return result;
  }
}
