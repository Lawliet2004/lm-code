import { add, h, type Child } from './dom';

/** Enough Markdown for an answer on a small screen. Links stay links, and
 * everything else is text. */
const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=$|[\s).,;:!?])/;
const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const BLOCK = /^\s*(?:```|~~~|#{1,6}\s|>|([-*_])(?:\s*\1){2,}\s*$)/;
const RULE = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;

function link(href: string, text: string) { return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text); }
function inline(text: string): Child[] {
  const out: Child[] = [];
  let rest = text;
  for (let found = INLINE.exec(rest); found; found = INLINE.exec(rest)) {
    if (found.index) out.push(rest.slice(0, found.index));
    const [whole, , code, strong, label, url, bare, before, soft] = found;
    if (code !== undefined) out.push(h('code', null, code.trim()));
    else if (strong !== undefined) out.push(h('strong', null, inline(strong)));
    else if (url !== undefined) out.push(link(url, label));
    else if (bare !== undefined) out.push(link(bare, bare));
    else out.push(before, h('em', null, soft));
    rest = rest.slice(found.index + whole.length);
  }
  if (rest) out.push(rest);
  return out;
}
/** Phones from before 2023 cannot read a pattern that looks behind itself, so this walks. */
function cells(row: string) {
  const found = [''];
  const text = row.trim().replace(/^\||\|$/g, '');
  for (let at = 0; at < text.length; at++) {
    if (text[at] === '\\' && text[at + 1] === '|') found[found.length - 1] += text[++at];
    else if (text[at] === '|') found.push('');
    else found[found.length - 1] += text[at];
  }
  return found.map(cell => inline(cell.trim()));
}
export const block = (code: string) => h('pre', { tabindex: 0 }, h('code', null, code));

export function markdown(text: string): Child[] {
  const lines = text.replace(/\r/g, '').split('\n'), out: Child[] = [];
  let at = 0;
  function list(indent: number): HTMLElement {
    const start = ITEM.exec(lines[at])![2];
    const node = h(start ? 'ol' : 'ul', start && start !== '1' ? { start } : null);
    let last: HTMLElement | undefined;
    while (at < lines.length) {
      const found = ITEM.exec(lines[at]);
      if (found && last && found[1].length > indent + 1) last.append(list(found[1].length));
      else if (found && found[1].length >= indent - 1) { last = h('li', null, inline(found[3])); node.append(last); at++; }
      // A line that is indented belongs to the item above it.
      else if (!found && last && /^\s{2,}\S/.test(lines[at])) add(last, [' ', inline(lines[at++].trim())]);
      else break;
    }
    return node;
  }
  while (at < lines.length) {
    const line = lines[at];
    const fence = /^\s*(```+|~~~+)/.exec(line)?.[1], heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (!line.trim()) at++;
    else if (fence) {
      const code: string[] = [];
      for (at++; at < lines.length && !lines[at].trim().startsWith(fence); at++) code.push(lines[at]);
      at++; out.push(block(code.join('\n')));
    } else if (heading) { out.push(h(heading[1].length < 3 ? 'h2' : 'h3', null, inline(heading[2]))); at++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(h('hr')); at++; }
    else if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      for (; at < lines.length && /^\s*>/.test(lines[at]); at++) quote.push(lines[at].replace(/^\s*>\s?/, ''));
      out.push(h('blockquote', null, markdown(quote.join('\n'))));
    } else if (ITEM.test(line)) out.push(list(ITEM.exec(line)![1].length));
    else if (line.includes('|') && RULE.test(lines[at + 1] ?? '')) {
      const head = cells(line), rows: Child[] = [];
      for (at += 2; at < lines.length && lines[at].includes('|'); at++) rows.push(h('tr', null, cells(lines[at]).map(cell => h('td', null, cell))));
      out.push(h('div', { class: 'table', tabindex: 0 }, h('table', null, h('thead', null, h('tr', null, head.map(cell => h('th', null, cell)))), h('tbody', null, rows))));
    } else {
      const words: string[] = [];
      while (at < lines.length && lines[at].trim() && !BLOCK.test(lines[at]) && !(words.length && ITEM.test(lines[at]))) words.push(lines[at++]);
      out.push(h('p', null, inline(words.join('\n'))));
    }
  }
  return out;
}
