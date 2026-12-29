import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { WorkSummary } from './WorkSummary';
import { computeWorkMeta } from '../lib/workSummary';
import type { Message, RunRecord } from '../lib/types';

const edit: Message = { id: 'edit', conversationId: 'chat', role: 'tool', status: 'complete', reasoning: '', createdAt: 1000, content: JSON.stringify({ request: { connector: 'Workspace', name: 'edit_file', arguments: { path: 'src/styles.css' }, decision: 'allowed' }, result: { diff: '--- a/src/styles.css\n+++ b/src/styles.css\n@@ -1 +1,2 @@\n-old\n+new\n+another\n' } }) };
const run: RunRecord = { id:'run', conversationId:'chat', status:'completed', createdAt:1000, updatedAt:232000 };

it('shows an exact saved task resume action and its pending acceptance checks', async () => {
  const resume = vi.fn();
  render(<WorkSummary messages={[]} run={{ ...run, status: 'paused' }} onResume={resume} events={[
    { id: 'end', conversationId: 'chat', runId: 'run', seq: 4, createdAt: 232000, eventType: 'turn_end', ignorable: false,
      payload: { partial: true, delivered: true, stopReason: 'budget_exhausted', taskStatus: 'budget_exhausted',
        resumeTaskId: 'goal-7', pendingWork: ['Release smoke test'], verification: { status: 'unverified' } } },
  ]}><p>Partial answer</p></WorkSummary>);
  expect(screen.getByLabelText('Task outcome')).toHaveTextContent('Paused at the work limit');
  expect(screen.getByLabelText('Task outcome')).toHaveTextContent('1 item left · changes not checked');
  expect(screen.getByText('Release smoke test')).not.toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(screen.getByText('Release smoke test')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
  expect(resume).toHaveBeenCalledWith('goal-7');
});

it('shows recorded duration and a compact expandable file-changes bar with actual diff counts', async () => {
  render(<WorkSummary messages={[edit]} run={run}><p>Updated the styles.</p></WorkSummary>);
  expect(screen.getByText('Worked for 3m 51s')).toBeVisible();
  expect(screen.getByLabelText('Recorded work summary')).toHaveTextContent('1 action · 1 file changed +2 −1');
  expect(screen.getByText('Edited 1 file')).toBeVisible();
  expect(screen.getAllByText('+2')[0]).toBeVisible();
  expect(screen.getAllByText('−1')[0]).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(screen.getByText(/--- a\/src\/styles.css/)).toBeVisible();
});

it('formats exact minute durations compactly and wires Review and file clicks to workspace callbacks', async () => {
  const onOpenFile = vi.fn();
  const onOpenReview = vi.fn();
  render(
    <WorkSummary
      messages={[edit]}
      run={{ ...run, createdAt: 1000, updatedAt: 121000 }}
      onOpenFile={onOpenFile}
      onOpenReview={onOpenReview}
    >
      <p>Updated.</p>
    </WorkSummary>,
  );
  expect(screen.getByText('Worked for 2m')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(onOpenReview).toHaveBeenCalledWith({
    conversationId: 'chat', turnId: 'edit',
    files: [expect.objectContaining({ path: 'src/styles.css', added: 2, removed: 1, missing: 0, diffs: [expect.objectContaining({ toolId: 'edit' })] })],
  });

  const openBtn = screen.getByRole('button', { name: /styles\.css/ });
  expect(openBtn).toHaveTextContent("src/styles.css");
  await userEvent.click(openBtn);
  expect(onOpenFile).toHaveBeenCalledWith('src/styles.css');
});

it('does not present failed edits as successful changes or invent a duration', () => {
  render(<WorkSummary messages={[{...edit,status:'error'}]}><p>Editing failed.</p></WorkSummary>);
  expect(screen.queryByLabelText('File changes')).not.toBeInTheDocument();
  expect(screen.queryByText(/Worked for/)).not.toBeInTheDocument();
  expect(screen.getByText('Work details')).toBeVisible();
});
it('does not call a cancelled run completed', () => {
  render(<WorkSummary messages={[]} run={{...run,status:'cancelled'}}><p>Stopped.</p></WorkSummary>);
  expect(screen.getByText('Stopped after 3m 51s')).toBeVisible();
});

it('groups repeated edits by path and supports expanding and collapsing files', async () => {
  render(<WorkSummary messages={[edit, { ...edit, id: 'second-edit' }]}><p>Done.</p></WorkSummary>);
  const summaryToggle = screen.getByRole('button', { name: /Edited 1 file/ });
  expect(summaryToggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getAllByText('+4')).toHaveLength(3);
  await userEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(summaryToggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getAllByText('+4')).toHaveLength(3);
  expect(screen.getAllByText(/--- a\/src\/styles.css/)).toHaveLength(2);
  expect(screen.getAllByText(/--- a\/src\/styles.css/)[0]).toBeVisible();
  await userEvent.click(summaryToggle);
  // The list stays mounted so it can fold, and leaves the tab order.
  expect(screen.getByText('styles.css').closest('[inert]')).not.toBeNull();
  await userEvent.click(summaryToggle);
  expect(screen.getByText('styles.css').closest('[inert]')).toBeNull();
});

it('reads envelope diff data and excludes denied or failed envelope edits', () => {
  const content = (status: string) => JSON.stringify({ request: { name: 'edit_file', arguments: { path: 'note.txt' } }, result: { status, data: { diff: '--- a/note.txt\n+++ b/note.txt\n-old\n+new' } } });
  const view = render(<WorkSummary messages={[{ ...edit, content: content('success') }]}><p>Done.</p></WorkSummary>);
  expect(screen.getByText('Edited 1 file')).toBeVisible();
  view.rerender(<WorkSummary messages={[{ ...edit, content: content('failure') }]}><p>Failed.</p></WorkSummary>);
  expect(screen.queryByLabelText('File changes')).not.toBeInTheDocument();
});

it('labels native change kinds and avoids reporting zero line changes without a recorded patch', async () => {
  const content = JSON.stringify({ request: { name: 'fileChange' }, result: { changes: [null, { path: 'obsolete.txt', kind: { type: 'delete' } }] } });
  render(<WorkSummary messages={[{ ...edit, content }]}><p>Done.</p></WorkSummary>);
  expect(screen.getByText('obsolete.txt')).toBeVisible();
  expect(screen.getByText('Deleted 1 file')).toBeVisible();
  expect(screen.getByText('Deleted')).toBeVisible();
  expect(screen.queryByText('+0')).toBeNull();
});

it('waits for the response to finish before adding the separate file review', () => {
  const view = render(<WorkSummary messages={[edit]} showActivity={false}><p>Editing styles.css</p></WorkSummary>);
  expect(screen.getByText('Editing styles.css')).toBeVisible();
  expect(screen.queryByLabelText('File changes')).toBeNull();
  view.rerender(<WorkSummary messages={[edit]}><p>Updated the styles.</p></WorkSummary>);
  expect(screen.getByLabelText('File changes')).toHaveTextContent('Edited 1 file');
});

it('lists the first three files by default and reveals the rest without opening their diffs', async () => {
  const changes = ['alpha.ts', 'beta.ts', 'gamma.ts', 'delta.ts', 'epsilon.ts'].map(path => ({ path, diff: '@@ -1 +1 @@\n-original\n+updated' }));
  const content = JSON.stringify({ request: { name: 'workspace_apply_patch' }, result: { data: { changes } } });
  render(<WorkSummary messages={[{ ...edit, content }]} hideWorkLine><p>Updated.</p></WorkSummary>);
  expect(screen.getByText('Edited 5 files')).toBeVisible();
  expect(screen.getByText('gamma.ts')).toBeVisible();
  expect(screen.queryByText('delta.ts')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show 2 more files' }));
  expect(screen.getByText('epsilon.ts')).toBeVisible();
  expect(screen.queryByText(/original/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show fewer files' }));
  expect(screen.queryByText('epsilon.ts')).toBeNull();
});

it('keeps instructions written for the model out of the paused notice', () => {
  render(<WorkSummary messages={[]} onResume={vi.fn()} events={[
    { id: 'end', conversationId: 'chat', runId: 'run', seq: 4, createdAt: 2000, eventType: 'turn_end', ignorable: false,
      payload: { partial: true, delivered: true, stopReason: 'pending_work', taskStatus: 'paused', resumeTaskId: 'task-1',
        pendingWork: ['Continue unfinished work from the recorded outcomes; resolve uncertain operations and collect fresh verification before claiming completion.'],
        verification: { status: 'unverified' } } },
  ]}><p>Answer</p></WorkSummary>);
  expect(screen.getByLabelText('Task outcome')).toHaveTextContent('Finished without final checks');
  expect(screen.queryByText(/resolve uncertain operations/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
});

it('times a paused run from its journal rather than its idle time', () => {
  const at = (seq: number, eventType: string, createdAt: number) => ({ id: String(seq), conversationId: 'chat', runId: 'run', seq, createdAt, eventType, ignorable: false, payload: {} });
  const meta = computeWorkMeta(3, [at(1, 'turn_start', 1000), at(2, 'turn_end', 4_381_000)], { ...run, status: 'paused', updatedAt: 999_999_999 });
  expect(meta.toggleLabel).toBe('Worked for 1h 13m');
});

it('adds the runs of a recovered turn together without the wait between them', () => {
  const at = (runId: string, seq: number, eventType: string, createdAt: number) => ({ id: String(seq), conversationId: 'chat', runId, seq, createdAt, eventType, ignorable: false, payload: {} });
  const meta = computeWorkMeta(3, [at('a', 1, 'turn_start', 0), at('a', 2, 'turn_end', 60_000), at('b', 3, 'turn_start', 500_000), at('b', 4, 'turn_end', 516_000)]);
  expect(meta.toggleLabel).toBe('Worked for 1m 16s');
});
