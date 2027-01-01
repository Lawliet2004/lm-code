/** Colors the Markdown in the message box. The characters stay exactly as typed. */
export type Mark = 'text' | 'mark' | 'heading' | 'bold' | 'italic' | 'both' | 'strike' | 'code' | 'block' | 'quote' | 'link' | 'bullet' | 'mention';
export interface Segment { kind: Mark; text: string }

/** Longer drafts are shown plain, so typing stays quick. */
const LONGEST = 12_000;
const HINT = /[*_`~[\]@$]|(?:^|\n)[ \t]*(?:#{1,6} |> ?|[-+] |\d+[.)] |\/)|https?:\/\//;
const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const INLINE = new RegExp([
  '(`+)(?=\\S)([^\\n]*?[^`\\n])\\1(?!`)',
  '(\\*\\*\\*)(?=\\S)([^\\n]*?\\S)\\*\\*\\*',
  '(\\*\\*|__)(?=\\S)([^\\n]*?\\S)\\5',
  '(~~)(?=\\S)([^\\n]*?\\S)~~',
  '(?<![\\w*])(\\*)(?=[^\\s*])([^*\\n]*?[^\\s*])\\*(?!\\*)',
  '(?<![\\w_])(_)(?=[^\\s_])([^_\\n]*?[^\\s_])_(?!\\w)',
  '(\\[)([^\\]\\n]+)(\\]\\([^)\\s]*\\))',
  '(https?://[^\\s<>)\\]]+)',
  '(?<=^|\\s)([@$][\\w./~-]*[\\w/])',
].join('|'), 'g');

export function hasMarkup(text: string) {
  return text.length <= LONGEST && HINT.test(text);
}

function inline(text: string, base: Mark, out: Segment[]) {
  let at = 0;
  const add = (kind: Mark, part: string) => {
    if (!part) return;
    const last = out[out.length - 1];
    if (last?.kind === kind) last.text += part;
    else out.push({ kind, text: part });
  };
  for (const match of text.matchAll(INLINE)) {
    add(base, text.slice(at, match.index));
    at = match.index + match[0].length;
    const around = (mark: string, kind: Mark, inner: string) => { add('mark', mark); add(kind, inner); add('mark', mark); };
    if (match[1]) around(match[1], 'code', match[2]);
    else if (match[3]) around(match[3], 'both', match[4]);
    else if (match[5]) around(match[5], 'bold', match[6]);
    else if (match[7]) around(match[7], 'strike', match[8]);
    else if (match[9]) around(match[9], 'italic', match[10]);
    else if (match[11]) around(match[11], 'italic', match[12]);
    else if (match[13]) { add('mark', match[13]); add('link', match[14]); add('mark', match[15]); }
    else if (match[16]) add('link', match[16]);
    else add('mention', match[17]);
  }
  add(base, text.slice(at));
}

export function composerSegments(text: string): Segment[] {
  const out: Segment[] = [];
  let fence = '';
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const end = index < lines.length - 1 ? '\n' : '';
    const mark = FENCE.exec(line);
    if (fence) {
      if (mark && mark[2][0] === fence[0] && mark[2].length >= fence.length && !mark[3].trim()) { fence = ''; out.push({ kind: 'mark', text: line + end }); }
      else out.push({ kind: 'block', text: line + end });
      return;
    }
    if (mark && !mark[3].includes('`')) { fence = mark[2]; out.push({ kind: 'mark', text: line + end }); return; }
    const heading = /^([ \t]*#{1,6} )(.*)$/.exec(line);
    const quote = /^([ \t]*(?:> ?)+)(.*)$/.exec(line);
    const bullet = /^([ \t]*(?:[-*+]|\d+[.)]) (?:\[[ xX]\] )?)(.*)$/.exec(line);
    const command = index === 0 ? /^(\/[a-z][\w:-]*)(.*)$/i.exec(line) : null;
    if (heading) { out.push({ kind: 'mark', text: heading[1] }); inline(heading[2], 'heading', out); }
    else if (quote) { out.push({ kind: 'mark', text: quote[1] }); inline(quote[2], 'quote', out); }
    else if (bullet) { out.push({ kind: 'bullet', text: bullet[1] }); inline(bullet[2], 'text', out); }
    else if (command) { out.push({ kind: 'mention', text: command[1] }); inline(command[2], 'text', out); }
    else inline(line, 'text', out);
    if (end) out.push({ kind: 'text', text: end });
  });
  return out.filter(segment => segment.text);
}
