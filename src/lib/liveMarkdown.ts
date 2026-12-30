/** A line that starts a block of its own, so markers opened above it are plain text. */
const BLOCK = /^[ \t]*(?:[-*+][ \t]|\d+[.)][ \t]|#{1,6}[ \t]|>|\|)/;
/** The start of a list item, heading, quote or rule before anything follows it.
 * Under a paragraph, a lone "-" would even turn that paragraph into a heading. */
const LONE_MARKER = /(?:^|\n)[ \t]*(?:[-*+]|\d+[.)]?|#{1,6}|>|[-=]{2,}|`{1,3}|~{1,3})[ \t]*$/;
const FENCE = /^[ \t>]*(?:[-*+][ \t]+|\d+[.)][ \t]+)?(`{3,}|~{3,})/;
const DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** Where the last paragraph, list item or heading starts, whether the text ends
 * inside a code fence, and where a fence starts that does not name its language yet. */
function lastPart(source: string): { from: number; fenced: boolean; unnamed: number } {
  let fence = '';
  let start = 0, at = 0, unnamed = -1;
  for (const line of source.split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) { fence = ''; start = at + line.length + 1; }
    } else if (mark) { fence = mark; if (at + line.length === source.length) unnamed = at; }
    else if (!line.trim()) start = at + line.length + 1;
    else if (BLOCK.test(line)) start = at;
    at += line.length + 1;
  }
  return { from: Math.min(start, source.length), fenced: fence !== '', unnamed };
}

/** Markdown whose end has not arrived yet, in the form it is about to have.
 * Open emphasis and code are closed, a link shows its text until its address is
 * complete, and markers without content wait. Nothing here is saved, and the
 * finished text is always rendered as it was written. */
export function settleMarkdown(source: string): string {
  const { from, fenced, unnamed } = lastPart(source);
  if (unnamed >= 0) return source.slice(0, unnamed);
  if (fenced) return source;
  const lone = LONE_MARKER.exec(source);
  if (lone) return settleMarkdown(source.slice(0, lone.index));

  // The header of a table is only one once the line below it is complete.
  const paragraph = source.lastIndexOf('\n\n') + 1;
  const lines = source.slice(paragraph).split('\n').filter((line, index) => index || line.trim());
  const row = lines.findIndex(line => /^[ \t]*\|/.test(line));
  if (row >= 0 && lines.length - row <= 2 && !DELIMITER.test(lines[row + 1] ?? '')) {
    const held = lines.slice(row).join('\n');
    return source.slice(0, source.length - held.length).trimEnd();
  }

  const text = source.slice(from);
  const open: { mark: string; at: number }[] = [];
  let bracket = -1;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') { index += 2; continue; }
    if (char === '`') {
      const run = /^`+/.exec(text.slice(index))![0];
      let close = index + run.length;
      while ((close = text.indexOf(run, close)) >= 0 && (text[close + run.length] === '`' || text[close - 1] === '`')) close += run.length;
      if (close < 0) {
        const code = text.slice(index + run.length);
        return source.slice(0, from + index) + (code.trim() ? run + code.trimEnd() + run : '') + closers(open);
      }
      index = close + run.length;
      continue;
    }
    if (char === '[') { bracket = index; index++; continue; }
    if (char === ']' && bracket >= 0) {
      if (text[index + 1] === '(') {
        const end = text.indexOf(')', index);
        if (end < 0) return settleLink(source, from, from + bracket, text.slice(bracket + 1, index), open);
        index = end + 1;
      } else index++;
      bracket = -1;
      continue;
    }
    const mark = char === '*' || char === '_' || char === '~' ? new RegExp(`^\\${char}{1,3}`).exec(text.slice(index))![0] : '';
    if (!mark) { index++; continue; }
    const before = text[index - 1], after = text[index + mark.length];
    const last = open[open.length - 1];
    if (last?.mark === mark && before !== undefined && !/\s/.test(before)) open.pop();
    else if ((after === undefined || !/\s/.test(after)) && !(char === '_' && before !== undefined && /\w/.test(before)) && (char !== '~' || mark === '~~')) open.push({ mark, at: index });
    index += mark.length;
  }
  if (bracket >= 0) return settleLink(source, from, from + bracket, text.slice(bracket + 1), open);
  return finish(source, from, open);
}

const closers = (open: { mark: string }[]) => open.map(({ mark }) => mark).reverse().join('');

/** "[Vitest docs](https://vi" reads as "Vitest docs". An image waits. */
function settleLink(source: string, from: number, at: number, label: string, open: { mark: string; at: number }[]): string {
  const image = source[at - 1] === '!';
  const text = source.slice(0, image ? at - 1 : at) + (image ? '' : label);
  return finish(text, from, open);
}

function finish(source: string, from: number, open: { mark: string; at: number }[]): string {
  let text = source;
  // A marker with nothing after it yet would show as itself.
  while (open.length && !text.slice(from + open[open.length - 1].at + open[open.length - 1].mark.length).trim()) {
    text = text.slice(0, from + open.pop()!.at);
  }
  return open.length ? text.trimEnd() + closers(open) : text;
}
