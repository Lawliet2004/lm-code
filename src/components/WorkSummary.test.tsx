import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { WorkSummary } from './WorkSummary';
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
  expect(screen.getByLabelText('Task outcome')).toHaveTextContent('Work budget reached');
  await userEvent.click(screen.getByText('Review pending work'));
  expect(screen.getByText('Release smoke test')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Resume task' }));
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
  expect(onOpenReview).toHaveBeenCalledOnce();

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
  expect(screen.getByText('Stopped for 3m 51s')).toBeVisible();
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
  expect(screen.queryByText('styles.css')).not.toBeInTheDocument();
  await userEvent.click(summaryToggle);
  expect(screen.getByText('styles.css')).toBeVisible();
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
  expect(screen.getByText('delete')).toBeVisible();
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
