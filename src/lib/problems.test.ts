import { expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ invoke: vi.fn(async () => {}), isTauri: vi.fn(() => true) }));
vi.mock('@tauri-apps/api/core', () => core);
import { reportProblem, watchProblems } from './problems';

it('writes each problem of the interface into the log once', () => {
  const error = new Error('No row');
  reportProblem('A message', error);
  reportProblem('A message', error);
  reportProblem('Error', 'ResizeObserver loop completed with undelivered notifications.');
  expect(core.invoke).toHaveBeenCalledTimes(1);
  expect(core.invoke).toHaveBeenCalledWith('diagnostics_report', { message: expect.stringContaining('A message: Error: No row') });
  watchProblems();
  window.dispatchEvent(new ErrorEvent('error', { message: 'late', error: new Error('late') }));
  expect(core.invoke).toHaveBeenCalledTimes(2);
  for (let index = 0; index < 100; index++) reportProblem('Many', index);
  expect(core.invoke).toHaveBeenCalledTimes(40);
});
