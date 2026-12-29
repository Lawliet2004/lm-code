/** Counts recorded hunk lines, including source beginning with ++ or --,
 * without allocating a full DiffRow[] array when collapsed. */
export function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let start = 0;
  while (start <= diff.length) {
    let end = diff.indexOf('\n', start);
    if (end === -1) end = diff.length;
    const text = diff.slice(start, end);
    start = end + 1;
    if (text.startsWith('@@ ')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk) {
        oldRemaining = Number(hunk[2] ?? 1);
        newRemaining = Number(hunk[4] ?? 1);
        continue;
      }
    }
    if (text.startsWith('diff ')) {
      oldRemaining = 0;
      newRemaining = 0;
      continue;
    }
    if (oldRemaining > 0 || newRemaining > 0) {
      const first = text[0];
      if (first === '+') {
        added++;
        newRemaining--;
      } else if (first === '-') {
        removed++;
        oldRemaining--;
      } else if (first === ' ') {
        oldRemaining--;
        newRemaining--;
      }
    }
  }
  return { added, removed };
}
