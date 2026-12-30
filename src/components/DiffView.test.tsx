import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DiffLines, diffCounts } from './DiffView';
it('shows source coordinates and syntax on changed sections', () => {
  const { container } = render(<DiffLines path="src/app.ts" diff={'--- a/src/app.ts\n+++ b/src/app.ts\n@@ -10,2 +20,2 @@\n const unchanged = true;\n-const old = 1;\n+const next = 2;'} />);
  const added = container.querySelector('.diff-line.add')!;
  expect([...added.querySelectorAll('.diff-gutter')].map(gutter => gutter.textContent)).toEqual(['', '21']);
  expect(added.querySelector('.hljs-keyword')).toHaveTextContent('const');
  expect(screen.getByLabelText('File changes')).toHaveAttribute('tabindex', '0');
});
it('counts source beginning with ++/-- without counting file headers', () => {
  const diff = '--- a/a\n+++ b/a\n@@ -1 +1 @@\n--- value\n+++ next\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +1 @@\n+new';
  expect(diffCounts(diff)).toEqual({ added: 2, removed: 1 });
});

it('collapses unchanged context while keeping changed lines and real coordinates visible', async () => {
  const { fireEvent } = await import('@testing-library/react');
  const context = Array.from({ length: 20 }, (_, index) => ` context ${index + 1}`).join('\n');
  const { container } = render(<DiffLines diff={`@@ -1,21 +1,21 @@\n${context}\n-old\n+new`} />);
  expect(screen.getByRole('button', { name: 'Show 14 unchanged lines' })).toBeInTheDocument();
  expect(screen.queryByText('context 10')).toBeNull();
  expect(container.querySelector('.diff-line.add .diff-content')).toHaveTextContent('+new');
  const toggle = screen.getByRole('button', { name: 'Show 14 unchanged lines' });
  toggle.focus(); fireEvent.click(toggle);
  expect(screen.getByRole('button', { name: 'Collapse unchanged lines' })).toBe(toggle);
  expect(toggle).toHaveFocus();
  expect(screen.getByText('context 10')).toBeInTheDocument();
  fireEvent.click(toggle);
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('context 10')).toBeNull();
});

it('pairs old and new coordinates without dropping unmatched deletions or additions', async () => {
  const { fireEvent } = await import('@testing-library/react');
  const { container } = render(<DiffLines diff={'@@ -7,3 +10,3 @@\n-one\n-two\n+three\n stay\n+four'} />);
  const toggle = screen.getByRole('button', { name: 'Side by side' });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const pairs = container.querySelectorAll('.diff-pair');
  expect(pairs).toHaveLength(4);
  expect(pairs[0].querySelector('.del')).toHaveTextContent('7-one');
  expect(pairs[0].querySelector('.add')).toHaveTextContent('10+three');
  expect(pairs[1].lastElementChild).toHaveClass('diff-spacer');
  expect(pairs[2].querySelectorAll('.diff-gutter')[1]).toHaveTextContent('11');
  expect(pairs[3].firstElementChild).toHaveClass('diff-spacer');
  fireEvent.click(toggle);
  expect(container.querySelectorAll('.diff-pair')).toHaveLength(0);
  expect(container.querySelectorAll('.diff-line.add')).toHaveLength(2);
});

it('emphasizes changed characters inside syntax spans without interpreting source markup', () => {
  const { container } = render(<DiffLines path="file.ts" diff={'@@ -1,2 +1,2 @@\n const intact = true;\n-const label = "<img> & old";\n+const label = "<img> & new";'} />);
  expect(container.querySelector('.diff-line:not(.hdr) .hljs-keyword')).toHaveTextContent('const');
  expect(container.querySelector('.del .hljs-string mark')).toHaveTextContent('old');
  expect(container.querySelector('.add .hljs-string mark')).toHaveTextContent('new');
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.add .diff-content')).toHaveTextContent('<img> & new');
});

it('anchors feedback to the correct side, path and commit across renames and deletes', () => {
  const add = vi.fn();
  const diff = [
    'diff --git a/old name.ts b/new name.ts', '--- a/old name.ts', '+++ b/new name.ts',
    '@@ -9,2 +12,2 @@', '-before', '+++ b/not-a-path', ' stay',
    'diff --git a/removed b/removed', '--- a/removed', '+++ /dev/null', '@@ -4 +0,0 @@', '-gone',
    'diff --git a/added b/added', '--- /dev/null', '+++ "b/\\303\\251cole.ts"', '@@ -0,0 +15 @@', '+text',
  ].join('\n');
  render(<DiffLines diff={diff} defaultSplit commit="a11ce" onAttachContext={add} />);
  expect(screen.getByLabelText('Comment on old name.ts:9 (before · a11ce)')).toBeInTheDocument();
  expect(screen.getByLabelText('Comment on new name.ts:13 (after · a11ce)')).toBeInTheDocument();
  expect(screen.getByLabelText('Comment on removed:4 (before · a11ce)')).toBeInTheDocument();
  expect(screen.getByLabelText('Comment on école.ts:15 (after · a11ce)')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Comment on new name.ts:12 (after · a11ce)'));
  const input = screen.getByLabelText('Review comment');
  expect(input).toHaveFocus();
  expect(screen.getByText('Add to chat')).toBeDisabled();
  fireEvent.change(input, { target: { value: '  Keep the old value  ' } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  expect(add).toHaveBeenCalledWith('new name.ts:12 (after · a11ce)\n+++ b/not-a-path', 'Keep the old value');
  expect(screen.getByRole('status')).toHaveTextContent('Added to chat draft');
  expect(screen.queryByLabelText('Review comment')).toBeNull();
});

it('preserves a comment through a Git refresh and leaves the input open when the draft is full', () => {
  const add = vi.fn().mockReturnValueOnce('Draft full');
  const before = '@@ -1 +1 @@\n-before\n+first';
  const after = '@@ -1 +1 @@\n-before\n+second';
  const view = render(<DiffLines path="file" diff={before} onAttachContext={add} />);
  fireEvent.click(screen.getByLabelText('Comment on file:1 (after)'));
  fireEvent.change(screen.getByLabelText('Review comment'), { target: { value: 'Explain this' } });
  view.rerender(<DiffLines path="file" diff={after} onAttachContext={add} />);
  expect(screen.getByText(/The diff changed/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Add to chat'));
  expect(screen.getByRole('alert')).toHaveTextContent('Draft full');
  expect(screen.getByLabelText('Review comment')).toHaveValue('Explain this');
  fireEvent.click(screen.getByText('Add to chat'));
  expect(add).toHaveBeenLastCalledWith('file:1 (after)\n+first', 'Explain this');
  expect(screen.getByText('second').closest('.diff-content')).toHaveTextContent('+second');
  fireEvent.click(screen.getByLabelText('Comment on file:1 (before)'));
  fireEvent.keyDown(screen.getByLabelText('Review comment'), { key: 'Escape' });
  expect(add).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText('Review comment')).toBeNull();
});

it('bounds the initial DOM for long patches and preserves the final source location on expansion', () => {
  const diff = '@@ -0,0 +1,1500 @@\n' + Array.from({ length: 1500 }, (_, n) => '+line ' + n).join('\n');
  const { container, rerender } = render(<DiffLines diff={diff} />);
  expect(container.querySelectorAll('.diff-line').length).toBeLessThanOrEqual(400);
  expect(container.querySelector('.comment-line')).toBeNull();
  for (let n = 0; n < 3; n++) fireEvent.click(screen.getByText('Show more changes'));
  expect(screen.queryByText('Show more changes')).toBeNull();
  expect(container.querySelector('.diff-line:last-child .diff-gutter:nth-child(2)')).toHaveTextContent('1500');
  expect(screen.getByText('line 1499').closest('.diff-content')).toHaveTextContent('+line 1499');
  rerender(<DiffLines diff={diff} excerpt />);
  expect(container.querySelectorAll('.diff-line')).toHaveLength(12);
});

it('leaves out what a step already says, and says how much lies between two parts', () => {
  const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -3,2 +3,2 @@', ' keep', '-old', '+new', '@@ -20 +20 @@ function later() {', '-before', '+after'].join('\n');
  const view = render(<DiffLines compact diff={diff} path="src/a.ts" />);
  const region = screen.getByLabelText('File changes');
  expect(region).not.toHaveTextContent(/@@|--- a|\+\+\+ b/);
  expect(region.querySelector('.diff-gap')).toHaveTextContent('15 unchanged lines');
  expect(screen.queryByRole('button', { name: 'Side by side' })).toBeNull();
  // One number per line: where it is now, or where it was.
  expect([...region.querySelectorAll('.diff-line')].map(line => [...line.querySelectorAll('.diff-gutter')].map(gutter => gutter.textContent)))
    .toEqual([['3'], ['4'], ['4'], ['20'], ['20']]);
  view.rerender(<DiffLines compact defaultSplit diff={diff} path="src/a.ts" />);
  expect(region.querySelectorAll('.diff-pair')).toHaveLength(3);
});

it('names each file once when a compact patch covers several', () => {
  const file = (name: string) => `diff --git a/${name} b/${name}\nindex 1..2 100644\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-x\n+y\n`;
  render(<DiffLines compact diff={file('one.ts') + file('two.ts')} />);
  expect([...document.querySelectorAll('.diff-file')].map(row => row.textContent)).toEqual(['one.ts', 'two.ts']);
  expect(screen.getByLabelText('File changes')).not.toHaveTextContent('index 1..2');
});
