import { expect, it } from 'vitest';
import { enableRestore, readEditors, saveEditors } from './workspaceSession';
it('only restores opted-in relative editor paths under the same project', () => {
  const layout = { root: '/work', paths: ['a.ts', '../other', '/outside', 'C:\\outside', 'a.ts'], open: true };
  saveEditors(layout);
  expect(readEditors('/work')).toBeUndefined();
  enableRestore(true);
  saveEditors(layout);
  expect(readEditors('/other')).toBeUndefined();
  expect(readEditors('/work')?.paths).toEqual(['a.ts']);
  enableRestore(false);
  enableRestore(true);
  expect(readEditors('/work')).toBeUndefined();
  enableRestore(false);
});
