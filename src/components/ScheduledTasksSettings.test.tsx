import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  scheduledTasks: vi.fn(), previewSchedule: vi.fn(), taskDeliveries: vi.fn(), onScheduler: vi.fn(async () => () => {}), maintenance: vi.fn(), workspaceGitAction: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { accessModesFor, newTask, scheduleLabel, took, when, type SavedTask, type TaskRun } from '../lib/scheduledTasks';
import { updateAppSettings } from '../lib/appSettings';
import type { ProviderConnection } from '../lib/types';
import { ScheduledTasksSettings } from './ScheduledTasksSettings';
import { readTime } from './ui/Fields';

const projects = [{ id: 'web', name: 'acme-web', path: '/work/web' }, { id: 'api', name: 'acme-api', path: '/work/api' }];
const providers = [{ id: 'k', name: 'Kimi', apiFormat: 'openai-chat-completions', baseUrl: 'https://k.example/v1', defaultModel: 'kimi-k2', models: ['kimi-k2'] }] as unknown as ProviderConnection[];
const saved = (values: Partial<SavedTask>): SavedTask => ({ ...newTask({ id: 'a', name: 'Morning review', prompt: 'Look at the commits.', projectId: 'web', model: { instanceId: 'lmcode', providerId: 'k', modelId: 'kimi-k2', label: 'kimi-k2' } }), enabled: true, next: Date.now() + 3_600_000, endpoint: null, signed: false, thread: null, ...values });
const run = (values: Partial<TaskRun>): TaskRun => ({ id: 'r', taskId: 'a', step: 0, at: Date.now() - 200_000, finishedAt: Date.now() - 80_000, conversationId: 'thread', error: null, status: 'completed', trigger: 'schedule', ...values });
let state: { tasks: SavedTask[]; runs: TaskRun[] };
beforeEach(() => {
  localStorage.clear();
  for (const mock of Object.values(api)) mock.mockClear();
  state = { tasks: [], runs: [] };
  api.scheduledTasks.mockReset().mockImplementation(async () => state);
  api.previewSchedule.mockReset().mockResolvedValue([Date.now() + 3_600_000]);
  api.taskDeliveries.mockReset().mockResolvedValue([]);
  api.maintenance.mockReset().mockResolvedValue({ settings: { closeToTray: false } });
  api.workspaceGitAction.mockReset().mockResolvedValue({ repository: true, branch: 'main', branches: ['main', 'next'] });
});
const page = (props = {}) => render(<ScheduledTasksSettings projects={projects} activeProjectId="web" providers={providers} preferredModel={{ providerId: 'k', modelId: 'kimi-k2' }} {...props} />);
const calls = (action: string) => api.scheduledTasks.mock.calls.filter(([name]) => name === action);

it('says when something runs in words', () => {
  updateAppSettings({ clock: '24' });
  expect([scheduleLabel({ kind: 'fixed', time: '09:00', days: [5, 1, 2, 3, 4] }), scheduleLabel({ kind: 'fixed', time: '21:15', days: [] }), scheduleLabel({ kind: 'fixed', time: '08:00', days: [1] }), scheduleLabel({ kind: 'fixed', time: '08:00', days: [0, 3] }),
    scheduleLabel({ kind: 'interval', every: 1, unit: 'hours' }), scheduleLabel({ kind: 'interval', every: 15, unit: 'minutes' })])
    .toEqual(['Weekdays at 09:00', 'Every day at 21:15', 'Mondays at 08:00', 'Wed, Sun at 08:00', 'Every hour', 'Every 15 minutes']);
  const noon = new Date(2026, 11, 31, 12).getTime();
  expect(when(new Date(2026, 11, 31, 18).getTime(), noon)).toBe('today, 18:00');
  expect(when(new Date(2027, 0, 1, 9).getTime(), noon)).toBe('tomorrow, 09:00');
  expect(when(new Date(2027, 0, 4, 9).getTime(), noon)).toBe('Monday, 09:00');
  expect(took(run({ at: 0, finishedAt: 125_000 }))).toBe('2 min');
  expect(accessModesFor({ instanceId: 'agy', driver: 'antigravity' }).map(mode => mode.id)).toEqual(['default', 'auto', 'turbo']);
});

it('reads times the way people write them', () => {
  expect(['9', '9:30', '21.15', '930', '1830', '9 pm', '12am', '7:05 a.m.'].map(readTime)).toEqual(['09:00', '09:30', '21:15', '09:30', '18:30', '21:00', '00:00', '07:05']);
  expect(['', '25', '9:75', '13 pm', 'noon'].map(readTime)).toEqual([null, null, null, null, null]);
});

describe('the list', () => {
  it('shows what runs next, what happened last and why nothing did', async () => {
    const user = userEvent.setup();
    const onOpenRun = vi.fn();
    state = { tasks: [saved({}), saved({ id: 'b', name: 'Nightly', enabled: false, next: null, projectId: 'api' })], runs: [run({ status: 'failed', error: 'The model did not answer.' }), run({ id: 'r2', trigger: 'manual' }), run({ id: 'r3', status: 'skipped', error: 'The check found nothing to do.', conversationId: null })] };
    page({ onOpenRun, onNavigate: vi.fn() });
    const row = (await screen.findByRole('button', { name: 'Morning review' })).closest('li')!;
    expect(within(row).getByText(/^Next (today|tomorrow),/)).toBeInTheDocument();
    expect(within(row).getByText(/Last: failed/)).toHaveTextContent('The model did not answer.');
    expect(await screen.findByText(/Tasks run while LM Code is open/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Off' })).getByText('Nightly')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Morning review' }));
    const history = within(row).getByRole('list', { name: 'Runs' });
    expect(within(history).getAllByRole('listitem').map(item => item.querySelector('strong')!.textContent)).toEqual(['Failed', 'Finished', 'Skipped']);
    expect(history).toHaveTextContent('started by you');
    await user.click(within(history).getAllByRole('button', { name: 'Open thread' })[0]);
    expect(onOpenRun).toHaveBeenCalledWith('thread');
    await user.click(screen.getByRole('combobox', { name: 'Project' }));
    await user.click(screen.getByRole('option', { name: /acme-api/ }));
    expect(screen.queryByText('Morning review')).toBeNull();
  });

  it('turns tasks on and off, runs them, and says what is missing', async () => {
    const user = userEvent.setup();
    state = { tasks: [saved({ enabled: false, model: null })], runs: [] };
    api.scheduledTasks.mockImplementation(async (action: string) => { if (action === 'enable') throw new Error('Choose a model.'); return state; });
    page();
    await user.click(await screen.findByRole('switch', { name: 'Turn on Morning review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a model.');
    await user.click(screen.getByRole('button', { name: 'Run Morning review now' }));
    expect(calls('run')).toEqual([['run', 'a', undefined]]);
    await user.click(screen.getByRole('button', { name: 'Actions for Morning review' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(calls('delete')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Actions for Morning review' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(calls('delete')).toEqual([['delete', 'a', undefined]]);
  });

  it('shows the next message before it is sent', async () => {
    const user = userEvent.setup();
    state = { tasks: [saved({ steps: ['Fix it', 'Check it again'] })], runs: [run({ status: 'waiting', step: 1, finishedAt: null })] };
    page();
    expect(await screen.findByText('Check it again')).toBeInTheDocument();
    expect(screen.getByText('Message 3 is ready to send.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send it' }));
    expect(calls('approveStep')).toEqual([['approveStep', 'r', { step: 1 }]]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls('cancel')).toEqual([['cancel', 'r', undefined]]);
  });

  it('shows the address of a webhook and what was sent to it', async () => {
    const user = userEvent.setup();
    state = { tasks: [saved({ schedule: { kind: 'webhook' }, next: null, endpoint: 'http://127.0.0.1:47831/hooks/tasks/abc' })], runs: [] };
    api.taskDeliveries.mockResolvedValue([{ id: 'd', at: Date.now(), outcome: 'filtered', reason: 'body.action was “closed”', query: {}, headers: { 'x-github-event': 'issues' }, body: '{"action":"closed"}', cut: false, runId: null }]);
    page();
    expect(await screen.findByText('Ready for requests')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Morning review' }));
    await user.click(screen.getByRole('radio', { name: 'Address and requests' }));
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('http://127.0.0.1:47831/hooks/tasks/abc');
    await user.click(await screen.findByText('Did not match'));
    expect(screen.getByText(/x-github-event: issues/)).toHaveTextContent('"action": "closed"');
    await user.click(screen.getByRole('button', { name: 'Send it again' }));
    expect(calls('replay')).toEqual([['replay', 'd', undefined]]);
    await user.click(screen.getByRole('button', { name: 'New address' }));
    await user.click(screen.getByRole('button', { name: 'Stop the old one?' }));
    expect(calls('rotate')).toEqual([['rotate', 'a', undefined]]);
  });
});

describe('the editor', () => {
  it('makes a task with the usual model and shows the next times', async () => {
    const user = userEvent.setup();
    updateAppSettings({ clock: '24' });
    page();
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Tidy up');
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Remove dead code.');
    expect(await screen.findByText(/^Next: (today|tomorrow),/)).toBeInTheDocument();
    const time = screen.getByRole('textbox', { name: 'Time' });
    await user.clear(time);
    await user.type(time, 'soon{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Write a time such as 9:30.');
    await user.clear(time);
    await user.type(time, '6 pm{Enter}');
    expect(time).toHaveValue('18:00');
    await user.click(screen.getByRole('button', { name: 'Friday' }));
    await waitFor(() => expect(api.previewSchedule).toHaveBeenLastCalledWith({ kind: 'fixed', time: '18:00', days: [1, 2, 3, 4] }));
    await user.click(screen.getByRole('combobox', { name: 'Start from' }));
    await user.click(screen.getByRole('option', { name: 'next' }));
    await user.click(screen.getByRole('combobox', { name: 'Permissions' }));
    await user.click(screen.getByRole('option', { name: /^Full access/ }));
    expect(screen.getByText(/Nobody watches a task while it runs/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    expect(calls('save')[0][2]).toMatchObject({ name: 'Tidy up', prompt: 'Remove dead code.', projectId: 'web', workspace: 'worktree', baseBranch: 'next', access: 'fullAccess', enabled: true,
      model: { instanceId: 'lmcode', modelId: 'kimi-k2' }, schedule: { kind: 'fixed', time: '18:00', days: [1, 2, 3, 4] } });
    expect(await screen.findByRole('heading', { name: 'Scheduled tasks' })).toBeInTheDocument();
  });

  it('keeps what was written when saving fails', async () => {
    const user = userEvent.setup();
    state = { tasks: [saved({})], runs: [] };
    page();
    await user.click(await screen.findByRole('button', { name: 'Actions for Morning review' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    api.scheduledTasks.mockRejectedValueOnce(new Error('Wait for the current run, or cancel it first.'));
    await user.clear(screen.getByRole('textbox', { name: 'Name' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Evening review');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wait for the current run');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Evening review');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('save')).toHaveLength(2));
    expect(calls('save')[1][2]).toMatchObject({ id: 'a', name: 'Evening review', enabled: true });
    expect(calls('save')[1][2]).not.toHaveProperty('endpoint');
  });

  it('asks a webhook for a signature and sends the secret on its own', async () => {
    const user = userEvent.setup();
    page();
    await user.click(await screen.findByRole('button', { name: 'Look at new GitHub issues' }));
    expect(screen.getByRole('textbox', { name: 'Condition 1 looks at' })).toHaveValue('body.action');
    await user.click(screen.getByRole('switch', { name: 'Ask for a signature' }));
    await user.type(screen.getByLabelText('Signing secret'), 'hush');
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(calls('sign')).toHaveLength(1));
    const task = calls('save')[0][2];
    expect(task.webhook).toEqual({ signature: { header: 'x-hub-signature-256', prefix: 'sha256=', base64: false }, filters: [{ path: 'body.action', op: 'is', value: 'opened' }], dedupe: '' });
    expect(JSON.stringify(task)).not.toContain('hush');
    expect(calls('sign')).toEqual([['sign', task.id, 'hush']]);
  });

  it('works in the folder when there is no repository', async () => {
    const user = userEvent.setup();
    api.workspaceGitAction.mockResolvedValue({ repository: false });
    page();
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    expect(await screen.findByText(/This project is not a Git repository/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    expect(calls('save')[0][2]).toMatchObject({ workspace: 'current', baseBranch: '' });
  });
});
