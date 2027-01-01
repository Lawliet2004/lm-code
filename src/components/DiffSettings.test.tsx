import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: String, api: {} }));

import { diffSettings, updateDiffSettings } from '../lib/diffSettings';
import { saveGitPreferences } from '../lib/gitPreferences';
import { splitDiffByFile } from '../lib/splitDiff';
import { PatchFiles } from './BranchCompare';
import { DiffSettings } from './DiffSettings';
import { DiffLines, wordlessChange } from './DiffView';

const file = (path: string, body: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${body}`;
const spaces = file('a.txt', '@@ -1,2 +1,2 @@\n-one\n-  two\n+one\n+    two\n');
const mixed = file('b.txt', '@@ -1,4 +1,5 @@\n keep\n-  moved\n-old\n+    moved\n+new\n+more\n last\n@@ -20,1 +21,1 @@\n-\tx\n+  x\n');
const lines = (kind: string) => [...document.querySelectorAll(`.diff-line.${kind}`)].map(line => line.textContent);
beforeEach(() => { localStorage.clear(); act(() => updateDiffSettings({})); });

it('shows every choice in the preview at once', async () => {
  const user = userEvent.setup();
  render(<DiffSettings />);
  expect(document.querySelector('.diff-pair')).toBeNull();
  await user.click(screen.getByRole('combobox', { name: 'Layout' }));
  await user.click(screen.getByRole('option', { name: /^Side by side/ }));
  expect(document.querySelector('.diff-pair')).not.toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Blue and orange' }));
  expect(document.documentElement.dataset.diffColors).toBe('blue');
  const before = lines('del').length;
  await user.click(screen.getByRole('switch', { name: 'Hide changes in spaces' }));
  expect(lines('del')).toHaveLength(before - 1);
  await user.click(screen.getByRole('switch', { name: 'Wrap long lines' }));
  expect(document.querySelector('.diff-lines')).not.toHaveAttribute('data-wrap');
  expect(diffSettings()).toEqual({ layout: 'split', colors: 'blue', hideSpaces: true, wrap: false, files: 'few' });
  await user.click(screen.getByRole('button', { name: 'Reset colors to default' }));
  expect(document.documentElement.dataset.diffColors).toBe('green');
});

it('keeps the layout that was chosen on the Git page before', () => {
  saveGitPreferences({ diffLayout: 'split', stashIncludeUntracked: true, autoFetch: true });
  localStorage.removeItem('lmcode.diffSettings.v1');
  expect(diffSettings().layout).toBe('split');
});

it('leaves out lines and parts where only spaces changed, with the right line numbers', () => {
  updateDiffSettings({ hideSpaces: true });
  const { rerender } = render(<DiffLines diff={mixed} path="b.txt" />);
  expect(lines('del')).toEqual(['3-old']);
  expect(lines('add')).toEqual(['3+new', '4+more']);
  expect([...document.querySelectorAll('.diff-line')].find(line => line.textContent?.includes('moved'))?.textContent).toBe('22     moved');
  expect(document.querySelectorAll('.diff-line.hdr')).toHaveLength(1);
  rerender(<DiffLines diff={spaces} path="a.txt" />);
  expect(screen.getByRole('status')).toHaveTextContent('Only spaces changed.');
  fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
  expect(lines('add')).toHaveLength(2);
});

it('folds files as chosen and keeps viewed ones folded until they change', async () => {
  const user = userEvent.setup();
  const files = splitDiffByFile(spaces + mixed);
  const { unmount } = render(<PatchFiles files={files} />);
  const group = (name: string) => screen.getByText(name).closest('details')!;
  expect(group('a.txt').open && group('b.txt').open).toBe(true);
  await user.click(within(group('a.txt')).getByRole('checkbox', { name: 'Viewed' }));
  expect(group('a.txt').open).toBe(false);
  expect(screen.getByText('1 of 2 viewed')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Fold all' }));
  expect(group('b.txt').open).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Open all' }));
  expect([group('a.txt').open, group('b.txt').open]).toEqual([false, true]);
  unmount();
  render(<PatchFiles files={splitDiffByFile(spaces.replace('    two', '\ttwo') + mixed)} />);
  expect(group('a.txt').open).toBe(true);
  expect(screen.getByText('2 files')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Side by side' }));
  expect(document.querySelectorAll('.diff-pair').length).toBeGreaterThan(2);
  // The card names the file, so Git's own headers are left out.
  expect(screen.queryByText(/^diff --git/)).toBeNull();
});

it('says in words what a change without lines is about', () => {
  const words = (text: string) => wordlessChange(`diff --git a/x b/y\n${text}\n`);
  expect(words('similarity index 100%\nrename from x\nrename to y')).toBe('Renamed from x. The content is the same.');
  expect(words('index 1..2 100644\nBinary files a/x and b/x differ')).toMatch(/^Binary file\./);
  expect(words('old mode 100644\nnew mode 100755')).toBe('Only its permissions changed.');
  expect(words('new file mode 100644\nindex 0..1')).toBe('A new, empty file.');
});
