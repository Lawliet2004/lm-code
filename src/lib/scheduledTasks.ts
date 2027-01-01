import { formatDateTime, formatTime } from './clock';
import { getDriverModeOptions, NATIVE_ACCESS_OPTIONS, type AgentModeOption } from './agentModes';

/** Where earlier versions kept the list. It moves to the app's database once. */
export const OLD_TASKS_KEY = 'lmcode.scheduledTasks.v1';

export type IntervalUnit = 'minutes' | 'hours' | 'days';
export type ScheduleKind = TaskSchedule['kind'];
export type TaskSchedule =
  | { kind: 'fixed'; time: string; days: number[] }
  | { kind: 'interval'; every: number; unit: IntervalUnit }
  | { kind: 'once'; runAt: string }
  | { kind: 'cron'; line: string }
  | { kind: 'webhook' };
export interface TaskModel { instanceId: string; driver?: string | null; modelId?: string | null; providerId?: string | null; label?: string | null }
export interface WebhookFilter { path: string; op: 'is' | 'isNot' | 'oneOf' | 'contains' | 'exists'; value: string }
export interface WebhookRules { signature: { header: string; prefix: string; base64: boolean } | null; filters: WebhookFilter[]; dedupe: string;
  /** Calls with the same text here become one run. `*` stands for all of them. */
  gather?: string; gatherSeconds?: number | null }

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  steps: string[];
  projectId: string | null;
  workspace: 'current' | 'worktree';
  baseBranch: string;
  model: TaskModel | null;
  schedule: TaskSchedule;
  destination: 'new-thread' | 'reuse-thread';
  access: string | null;
  effort: string | null;
  commands: boolean;
  notify: 'always' | 'problems' | 'never';
  missed: 'once' | 'skip';
  busy: 'wait' | 'skip';
  minutes: number | null;
  settle: boolean;
  setup: string;
  check: string;
  webhook: WebhookRules;
  createdAt: number;
  updatedAt: number;
}
/** A task with what the scheduler knows about it. */
export interface SavedTask extends ScheduledTask { enabled: boolean; next: number | null; endpoint: string | null; signed: boolean; thread: string | null }
export interface TaskRun {
  id: string; taskId: string; step: number; at: number; finishedAt: number | null; conversationId: string | null; error: string | null;
  status: 'queued' | 'running' | 'stopping' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'skipped';
  trigger: 'schedule' | 'late' | 'manual' | 'webhook' | '';
}
export interface TaskDelivery {
  id: string; at: number; outcome: 'started' | 'gathered' | 'filtered' | 'duplicate' | 'busy' | 'refused'; reason: string | null;
  query: Record<string, string>; headers: Record<string, string>; body: string; cut: boolean; runId: string | null;
}

export const isActive = (run: TaskRun) => ['queued', 'running', 'stopping', 'waiting'].includes(run.status);
/** Monday first, the way a week is planned. */
export const WEEKDAYS = [[1, 'Mon', 'Monday'], [2, 'Tue', 'Tuesday'], [3, 'Wed', 'Wednesday'], [4, 'Thu', 'Thursday'], [5, 'Fri', 'Friday'], [6, 'Sat', 'Saturday'], [0, 'Sun', 'Sunday']] as const;

const pad = (value: number) => String(value).padStart(2, '0');
/** The next full hour, the way a date field writes it. */
export function nextHour(now = new Date()): string {
  const at = new Date(now.getTime() + 3_600_000);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:00`;
}
export function firstSchedule(kind: ScheduleKind): TaskSchedule {
  if (kind === 'fixed') return { kind, time: '09:00', days: [1, 2, 3, 4, 5] };
  if (kind === 'interval') return { kind, every: 2, unit: 'hours' };
  if (kind === 'once') return { kind, runAt: nextHour() };
  if (kind === 'cron') return { kind, line: '0 9 1 * *' };
  return { kind };
}

export function newTask(values: Partial<ScheduledTask> = {}): ScheduledTask {
  const id = `st_${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`}`;
  return {
    id, name: '', prompt: '', steps: [], projectId: null, workspace: 'worktree', baseBranch: '', model: null, schedule: firstSchedule('fixed'), destination: 'new-thread',
    access: null, effort: null, commands: false, notify: 'always', missed: 'once', busy: 'wait', minutes: null, settle: false, setup: '', check: '',
    webhook: { signature: null, filters: [], dedupe: '' }, createdAt: 0, updatedAt: 0, ...values,
  };
}
/** Only what the user can change. */
export function editable({ enabled: _enabled, next: _next, endpoint: _endpoint, signed: _signed, thread: _thread, ...task }: SavedTask): ScheduledTask {
  return task;
}

/** `09:00` on the clock the user chose. */
const clockTime = (time: string) => { const [hour, minute] = time.split(':').map(Number); return formatTime(new Date(2026, 0, 5, hour || 0, minute || 0)); };
export function scheduleLabel(schedule: TaskSchedule): string {
  switch (schedule.kind) {
    case 'interval': {
      const { every, unit } = schedule;
      return every === 1 ? `Every ${{ minutes: 'minute', hours: 'hour', days: 'day' }[unit]}` : `Every ${every} ${unit}`;
    }
    case 'fixed': {
      const days = [...new Set(schedule.days)].sort((a, b) => a - b).join('');
      const names = WEEKDAYS.filter(([day]) => schedule.days.includes(day));
      const when = !days || days === '0123456' ? 'Every day' : days === '12345' ? 'Weekdays' : days === '06' ? 'Weekends' : names.length === 1 ? `${names[0][2]}s` : names.map(([, short]) => short).join(', ');
      return `${when} at ${clockTime(schedule.time)}`;
    }
    case 'once': return `Once, ${formatDateTime(new Date(schedule.runAt))}`;
    case 'cron': return `Cron ${schedule.line}`;
    case 'webhook': return 'When its address is called';
  }
}

const DAY = 86_400_000;
/** "today, 09:00", "tomorrow, 09:00", "Mon, 09:00" or the date. */
export function when(at: number, now = Date.now()): string {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(at) - midnight(now)) / DAY);
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : days > 1 && days < 7 ? WEEKDAYS.find(([value]) => value === new Date(at).getDay())![2] : '';
  return day ? `${day}, ${formatTime(at)}` : formatDateTime(at);
}
export function took(run: TaskRun): string {
  if (!run.finishedAt || run.status === 'skipped') return '';
  const seconds = Math.max(0, Math.round((run.finishedAt - run.at) / 1000));
  return seconds < 60 ? `${seconds} s` : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
}

/** The permission modes of whoever runs the task. */
export function accessModesFor(model: TaskModel | null, supported?: string[]): AgentModeOption[] {
  return !model || model.instanceId === 'lmcode' ? NATIVE_ACCESS_OPTIONS : getDriverModeOptions(model.driver ?? model.instanceId, supported);
}

/** What the window of an earlier version kept, if it is still there. */
export function oldTasks(): unknown[] {
  try { const found: unknown = JSON.parse(localStorage.getItem(OLD_TASKS_KEY) ?? '[]'); return Array.isArray(found) ? found : []; } catch { return []; }
}
