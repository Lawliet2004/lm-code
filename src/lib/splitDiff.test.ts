import { expect, it } from 'vitest';
import { splitDiffByFile } from './splitDiff';
import { formatRelativeTime } from './relativeTime';

it('splits a multi-file diff and names added, deleted, and renamed files', () => {
  const edited = 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-diff --git is text here\n+new\n';
  const deleted = 'diff --git a/old file.ts b/old file.ts\ndeleted file mode 100644\n--- a/old file.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n';
  const renamed = 'diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n';
  const files = splitDiffByFile(edited + deleted + renamed);
  expect(files.map(file => file.path)).toEqual(['x.ts', 'old file.ts', 'b.ts']);
  expect(files.map(file => file.diff).join('')).toBe(edited + deleted + renamed);
  expect(splitDiffByFile('')).toEqual([]);
});

it('formats past times and tolerates a missing date', () => {
  expect(formatRelativeTime(0, 2 * 3_600_000)).toMatch(/2/);
  expect(formatRelativeTime(NaN)).toBe('');
});
