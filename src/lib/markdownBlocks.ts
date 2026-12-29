import { fromMarkdown } from 'mdast-util-from-markdown';
import { mathMarkdown, protectedRanges, type ProtectedRange, type SourceSpan } from './mathMarkdown';

export interface MarkdownBlock { offset: number; content: string; stable: boolean }

type Node = ReturnType<typeof fromMarkdown>['children'][number];

const isDefinition = (node: Node): boolean =>
  node.type === 'definition' || ('children' in node && (node.children as Node[]).some(isDefinition));

/** A link or footnote definition can change text anywhere above it. */
function hasDefinition(source: string, nodes: Node[], ranges: ProtectedRange[]): boolean {
  if (!source.includes(']:')) return false;
  if (nodes.some(isDefinition)) return true;
  // Footnotes are a GFM extension that this parser reads as ordinary text.
  for (const match of source.matchAll(/^[ \t>*+\-\d.)]*\[\^[^\]\s]+\]:/gm)) {
    if (!ranges.some(range => match.index >= range.start && match.index < range.end)) return true;
  }
  return false;
}

/** Boundaries only: rendering still uses the single react-markdown pipeline.
 * Keep two trailing CommonMark blocks mutable, and commit only at blank-line
 * boundaries that no formula crosses. Only the uncommitted tail is parsed.
 * Definitions fall back to a single block, because they change earlier text. */
export class MarkdownBlockBuffer {
  private source = '';
  private stable: MarkdownBlock[] = [];
  private offset = 0;
  parsedCharacters = 0;

  update(source: string): MarkdownBlock[] {
    if (!source.startsWith(this.source)) { this.stable = []; this.offset = 0; }
    this.source = source;
    const tail = source.slice(this.offset);
    this.parsedCharacters += tail.length;
    const tree = fromMarkdown(tail);
    const nodes = tree.children;
    const ranges = protectedRanges(tree);
    if (hasDefinition(tail, nodes, ranges)) {
      this.stable = []; this.offset = 0;
      return [{ offset: 0, content: source, stable: false }];
    }
    const formulas: SourceSpan[] = [];
    mathMarkdown(tail, { ranges, formulas });
    // Render each known blank-line block immediately, with stable offset keys.
    // Only the safe prefix enters the cache; the two trailing AST blocks are
    // rechecked for continuation/setext/list changes on the next append.
    const boundaries: { end: number; stable: boolean }[] = [];
    for (let index = 0; index < nodes.length - 1; index++) {
      const end = nodes[index].position?.end.offset;
      const next = nodes[index + 1].position?.start.offset;
      if (end === undefined || next === undefined || !/\r?\n[\t ]*\r?\n/.test(tail.slice(end, next))) continue;
      if (formulas.some(formula => formula.start < next && next <= formula.end)) continue;
      boundaries.push({ end: next, stable: index < nodes.length - 2 });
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
