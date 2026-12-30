/** Comparing two texts line by line costs their product. Past this, the lines
 * between the shared start and end are shown as one replaced block. */
const MAX_CELLS = 400_000;
const CONTEXT = 3;

const linesOf = (text: string) => text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];

/** What changed between two texts, as a unified diff. Requests quote whole
 * passages to change one line of them, so shared lines have to be found. */
export function lineDiff(before: string, after: string): string {
  const a = linesOf(before), b = linesOf(after);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;

  const rows: string[] = a.slice(0, start).map(line => ` ${line}`);
  const old = a.slice(start, a.length - end), next = b.slice(start, b.length - end);
  if (old.length * next.length > MAX_CELLS) rows.push(...old.map(line => `-${line}`), ...next.map(line => `+${line}`));
  else {
    const width = next.length + 1;
    const shared = new Uint32Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--) {
      shared[i * width + j] = old[i] === next[j] ? shared[(i + 1) * width + j + 1] + 1
        : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
    }
    let i = 0, j = 0;
    // Removed lines come before the added ones that replace them.
    let added: string[] = [];
    const flush = () => { rows.push(...added); added = []; };
    while (i < old.length || j < next.length) {
      if (i < old.length && j < next.length && old[i] === next[j]) { flush(); rows.push(` ${old[i++]}`); j++; }
      else if (j < next.length && (i === old.length || shared[i * width + j + 1] > shared[(i + 1) * width + j])) added.push(`+${next[j++]}`);
      else rows.push(`-${old[i++]}`);
    }
    flush();
  }
  rows.push(...a.slice(a.length - end).map(line => ` ${line}`));

  const changed = rows.flatMap((row, index) => row[0] === ' ' ? [] : [index]);
  const hunks: string[] = [];
  let oldLine = 1, newLine = 1, at = 0;
  for (let index = 0; index < changed.length;) {
    let last = changed[index];
    const from = Math.max(at, last - CONTEXT);
    while (index < changed.length && changed[index] - last <= CONTEXT * 2 + 1) last = changed[index++];
    const to = Math.min(rows.length, last + CONTEXT + 1);
    // Everything skipped is shared, so both sides move on together.
    oldLine += from - at;
    newLine += from - at;
    const part = rows.slice(from, to);
    const removed = part.filter(row => row[0] !== '+').length, inserted = part.filter(row => row[0] !== '-').length;
    hunks.push(`@@ -${oldLine},${removed} +${newLine},${inserted} @@`, ...part);
    oldLine += removed;
    newLine += inserted;
    at = to;
  }
  return hunks.join('\n');
}
