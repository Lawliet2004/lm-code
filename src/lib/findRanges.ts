/** Interface text inside a message. It is not part of what was written. */
const SKIPPED = 'button, time, textarea, select, [aria-hidden="true"], .sr-only, .reasoning-activity, .message-actions, .message-user-meta, .code-block-header, .message-attachment-list';
const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote, dt, dd, summary, div, article';

/** Lower case with one unit for each original unit, so offsets stay valid. */
function fold(text: string) {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from(text, char => { const next = char.toLowerCase(); return next.length === char.length ? next : char; }).join('');
}

/** Where `query` appears in the readable text of one message, in reading order. */
export function textRanges(root: Element, query: string): Range[] {
  const needle = fold(query.trim());
  if (!needle) return [];
  const nodes: { node: Text; start: number }[] = [];
  let text = '';
  let block: Element | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node => node instanceof Element
      ? node.matches(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
      : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    // A match may cross bold text or a link, but never two paragraphs.
    const parent = node.parentElement?.closest(BLOCKS) ?? null;
    if (nodes.length && parent !== block) text += '\n';
    block = parent;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  const folded = fold(text);
  const ranges: Range[] = [];
  let cursor = 0;
  const locate = (offset: number, end: boolean) => {
    while (cursor + 1 < nodes.length && (end ? nodes[cursor + 1].start < offset : nodes[cursor + 1].start <= offset)) cursor++;
    const { node, start } = nodes[cursor];
    return [node, Math.min(node.length, offset - start)] as const;
  };
  for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + needle.length)) {
    const range = document.createRange();
    range.setStart(...locate(at, false));
    range.setEnd(...locate(at + needle.length, true));
    ranges.push(range);
  }
  return ranges;
}

/** The rendered elements of each message, in reading order. */
export type MessageIndex = ReadonlyMap<string, HTMLElement[]>;

/** Reads the document once, however many messages are looked up after it.
 * Progress notes of a reply are rendered on their own, under a derived ID. */
export function indexMessages(container: Element): MessageIndex {
  const index = new Map<string, HTMLElement[]>();
  for (const node of container.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const id = node.dataset.messageId!.replace(/-round-\d+$/, '');
    const nodes = index.get(id);
    if (nodes) nodes.push(node); else index.set(id, [node]);
  }
  return index;
}

export function messageRanges(index: MessageIndex, messageId: string, query: string): Range[] {
  return index.get(messageId)?.flatMap(node => textRanges(node, query)) ?? [];
}

const ALL = 'thread-find';
const ACTIVE = 'thread-find-active';
const highlights = () => (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined' ? CSS.highlights : undefined);

/** Paints matches without changing the document, which React owns. */
export function paintMatches(all: Range[], active?: Range) {
  const registry = highlights();
  if (!registry) return;
  if (all.length) registry.set(ALL, new Highlight(...all)); else registry.delete(ALL);
  if (active) {
    const top = new Highlight(active);
    top.priority = 1;
    registry.set(ACTIVE, top);
  } else registry.delete(ACTIVE);
}
