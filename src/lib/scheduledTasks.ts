import { useEffect, useState } from 'react';

export const SCHEDULED_TASKS_STORAGE_KEY = 'lmcode.scheduledTasks.v1';
export const SCHEDULED_TASKS_CHANGED_EVENT = 'lmcode-scheduled-tasks-changed';

export type ScheduledTaskDestination = 'new-thread' | 'reuse-thread';
export type ScheduledTaskWorkspace = 'worktree' | 'current';
export type IntervalUnit = 'minutes' | 'hours' | 'days';
export type ScheduleKind = 'interval' | 'fixed' | 'once' | 'webhook';

export interface ScheduledTaskModel {
  instanceId: string;
  driver?: string;
  modelId?: string;
  providerId?: string | null;
  label: string;
}

export type ScheduledTaskSchedule =
  | { kind: 'interval'; every: number; unit: IntervalUnit }
  | { kind: 'fixed'; time: string; days: number[] }
  | { kind: 'once'; runAt: string }
  | { kind: 'webhook'; token: string };

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  environmentId: string;
  environmentLabel: string;
  destination: ScheduledTaskDestination;
  projectId: string | null;
  workspace: ScheduledTaskWorkspace;
  baseBranch: string;
  model: ScheduledTaskModel | null;
  schedule: ScheduledTaskSchedule;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
}

export interface ScheduledTaskEnvironmentOption {
  id: string;
  label: string;
  subtitle: string;
}

export const LOCAL_ENVIRONMENT_ID = 'local';

export const DEFAULT_ENVIRONMENTS: readonly ScheduledTaskEnvironmentOption[] = [
  {
    id: LOCAL_ENVIRONMENT_ID,
    label: 'This computer',
    subtitle: 'Local desktop runtime',
  },
];

export const WEEKDAY_OPTIONS: readonly { value: number; short: string; label: string }[] = [
  { value: 1, short: 'Mon', label: 'Monday' },
  { value: 2, short: 'Tue', label: 'Tuesday' },
  { value: 3, short: 'Wed', label: 'Wednesday' },
  { value: 4, short: 'Thu', label: 'Thursday' },
  { value: 5, short: 'Fri', label: 'Friday' },
  { value: 6, short: 'Sat', label: 'Saturday' },
  { value: 0, short: 'Sun', label: 'Sunday' },
];

export function createTaskId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `st_${crypto.randomUUID()}`;
    }
  } catch {
    // Fall back below when randomUUID is unavailable.
  }
  return `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function generateWebhookToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall back below when getRandomValues is unavailable.
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`.slice(0, 24);
}

export function webhookEndpointPreview(token: string): string {
  const safe = token.trim() || 'pending';
  return `http://127.0.0.1/hooks/tasks/${safe}`;
}

export function defaultOnceDateTime(now = new Date()): string {
  const target = new Date(now.getTime() + 60 * 60 * 1000);
  target.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
}

export function createDefaultSchedule(kind: ScheduleKind, existingToken?: string): ScheduledTaskSchedule {
  switch (kind) {
    case 'interval':
      return { kind: 'interval', every: 1, unit: 'hours' };
    case 'fixed':
      return { kind: 'fixed', time: '09:00', days: [1, 2, 3, 4, 5] };
    case 'once':
      return { kind: 'once', runAt: defaultOnceDateTime() };
    case 'webhook':
      return { kind: 'webhook', token: existingToken || generateWebhookToken() };
  }
}

export function formatBaseBranchLabel(branch: string): string {
  const trimmed = branch.trim();
  if (!trimmed || trimmed === 'HEAD') return 'Current branch (HEAD)';
  if (trimmed.startsWith('From ')) return trimmed;
  if (trimmed.includes('/')) {
    const [, ...rest] = trimmed.split('/');
    const shortName = rest.join('/');
    if (shortName) return `From ${shortName} (remote)`;
  }
  return `From ${trimmed}`;
}

export function formatScheduleBadge(schedule: ScheduledTaskSchedule): string {
  switch (schedule.kind) {
    case 'interval': {
      const n = Math.max(1, Math.round(schedule.every));
      if (schedule.unit === 'minutes') return n === 1 ? 'Every minute' : `Every ${n}m`;
      if (schedule.unit === 'hours') return n === 1 ? 'Every hour' : `Every ${n}h`;
      return n === 1 ? 'Every day' : `Every ${n}d`;
    }
    case 'fixed': {
      const time = /^\d{2}:\d{2}$/.test(schedule.time) ? schedule.time : '09:00';
      const sorted = [...new Set(schedule.days)].sort((a, b) => a - b);
      if (sorted.length === 0 || sorted.length === 7) return `Daily at ${time}`;
      if (
        sorted.length === 5 &&
        sorted[0] === 1 &&
        sorted[1] === 2 &&
        sorted[2] === 3 &&
        sorted[3] === 4 &&
        sorted[4] === 5
      ) {
        return `Weekdays at ${time}`;
      }
      if (sorted.length === 2 && sorted[0] === 0 && sorted[1] === 6) {
        return `Weekends at ${time}`;
      }
      const labels = WEEKDAY_OPTIONS.filter(d => sorted.includes(d.value)).map(d => d.short);
      return `${labels.join(', ')} at ${time}`;
    }
    case 'once': {
      const parsed = new Date(schedule.runAt);
      if (!Number.isFinite(parsed.getTime())) return 'Once';
      const formatted = parsed.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      return `Once · ${formatted}`;
    }
    case 'webhook':
      return 'Webhook trigger';
  }
}

export function formatNextRunLabel(schedule: ScheduledTaskSchedule, enabled: boolean, now = new Date()): string {
  if (!enabled) return 'Paused';
  switch (schedule.kind) {
    case 'interval': {
      const n = Math.max(1, Math.round(schedule.every));
      if (schedule.unit === 'minutes') return n === 1 ? 'Runs every minute' : `Runs every ${n} minutes`;
      if (schedule.unit === 'hours') return n === 1 ? 'Runs every hour' : `Runs every ${n} hours`;
      return n === 1 ? 'Runs every day' : `Runs every ${n} days`;
    }
    case 'fixed': {
      const match = /^(\d{2}):(\d{2})$/.exec(schedule.time);
      if (!match) return 'Set a valid time';
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      const allowedDays = schedule.days.length > 0 ? new Set(schedule.days) : null;
      for (let offset = 0; offset <= 7; offset += 1) {
        const candidate = new Date(now);
        candidate.setDate(now.getDate() + offset);
        candidate.setHours(hour, minute, 0, 0);
        if (candidate.getTime() <= now.getTime()) continue;
        if (allowedDays && !allowedDays.has(candidate.getDay())) continue;
        const timeText = candidate.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        if (offset === 0) return `Next: today at ${timeText}`;
        if (offset === 1) return `Next: tomorrow at ${timeText}`;
        const dayText = candidate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        return `Next: ${dayText} at ${timeText}`;
      }
      return 'Next run scheduled';
    }
    case 'once': {
      const target = new Date(schedule.runAt);
      if (!Number.isFinite(target.getTime())) return 'Choose a date and time';
      if (target.getTime() <= now.getTime()) return 'Selected time is in the past';
      return `Scheduled for ${target.toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })}`;
    }
    case 'webhook':
      return 'Triggers on incoming webhook POST';
  }
}

export function formatRelativeRunTime(timestamp: number | null, nowMs = Date.now()): string | null {
  if (!timestamp || !Number.isFinite(timestamp)) return null;
  const diff = Math.max(0, nowMs - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function matchesTaskScope(
  task: ScheduledTask,
  projectScopeId: string | null,
  environmentScopeId: string,
): boolean {
  if (projectScopeId !== null && task.projectId !== projectScopeId) {
    return false;
  }
  if (environmentScopeId !== 'all' && task.environmentId !== environmentScopeId) {
    return false;
  }
  return true;
}

function sanitizeModel(value: unknown): ScheduledTaskModel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.instanceId !== 'string' || !raw.instanceId.trim()) return null;
  if (typeof raw.label !== 'string' || !raw.label.trim()) return null;
  return {
    instanceId: raw.instanceId.trim(),
    label: raw.label.trim().slice(0, 120),
    driver: typeof raw.driver === 'string' && raw.driver.trim() ? raw.driver.trim() : undefined,
    modelId: typeof raw.modelId === 'string' && raw.modelId.trim() ? raw.modelId.trim() : undefined,
    providerId:
      typeof raw.providerId === 'string'
        ? raw.providerId
        : raw.providerId === null
          ? null
          : undefined,
  };
}

function sanitizeSchedule(value: unknown): ScheduledTaskSchedule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createDefaultSchedule('interval');
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind === 'fixed') {
    const time = typeof raw.time === 'string' && /^\d{2}:\d{2}$/.test(raw.time) ? raw.time : '09:00';
    const days = Array.isArray(raw.days)
      ? [...new Set(raw.days.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))]
      : [];
    return { kind: 'fixed', time, days };
  }
  if (raw.kind === 'once') {
    const runAt = typeof raw.runAt === 'string' && raw.runAt.trim() ? raw.runAt.trim() : defaultOnceDateTime();
    return { kind: 'once', runAt };
  }
  if (raw.kind === 'webhook') {
    const token =
      typeof raw.token === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(raw.token)
        ? raw.token
        : generateWebhookToken();
    return { kind: 'webhook', token };
  }
  const every =
    typeof raw.every === 'number' && Number.isFinite(raw.every)
      ? Math.max(1, Math.min(10080, Math.round(raw.every)))
      : 1;
  const unit: IntervalUnit =
    raw.unit === 'minutes' || raw.unit === 'hours' || raw.unit === 'days' ? raw.unit : 'hours';
  return { kind: 'interval', every, unit };
}

function sanitizeTask(value: unknown): ScheduledTask | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const now = Date.now();
  return {
    id: raw.id.trim(),
    name: raw.name.trim().slice(0, 140),
    prompt: typeof raw.prompt === 'string' ? raw.prompt.slice(0, 8000) : '',
    environmentId:
      typeof raw.environmentId === 'string' && raw.environmentId.trim()
        ? raw.environmentId.trim()
        : LOCAL_ENVIRONMENT_ID,
    environmentLabel:
      typeof raw.environmentLabel === 'string' && raw.environmentLabel.trim()
        ? raw.environmentLabel.trim().slice(0, 80)
        : 'This computer',
    destination: raw.destination === 'reuse-thread' ? 'reuse-thread' : 'new-thread',
    projectId: typeof raw.projectId === 'string' && raw.projectId.trim() ? raw.projectId.trim() : null,
    workspace: raw.workspace === 'current' ? 'current' : 'worktree',
    baseBranch: typeof raw.baseBranch === 'string' ? raw.baseBranch.trim().slice(0, 160) : '',
    model: sanitizeModel(raw.model),
    schedule: sanitizeSchedule(raw.schedule),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
    lastRunAt: typeof raw.lastRunAt === 'number' && Number.isFinite(raw.lastRunAt) ? raw.lastRunAt : null,
  };
}

export function loadScheduledTasks(): ScheduledTask[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SCHEDULED_TASKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeTask).filter((item): item is ScheduledTask => item !== null);
  } catch {
    return [];
  }
}

export function saveScheduledTasks(tasks: ScheduledTask[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SCHEDULED_TASKS_STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(SCHEDULED_TASKS_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch errors in non-browser contexts.
  }
}

export function useScheduledTasks(): [ScheduledTask[], (updater: (prev: ScheduledTask[]) => ScheduledTask[]) => void] {
  const [tasks, setTasks] = useState<ScheduledTask[]>(loadScheduledTasks);

  useEffect(() => {
    const sync = () => setTasks(loadScheduledTasks());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SCHEDULED_TASKS_STORAGE_KEY) sync();
    };
    window.addEventListener(SCHEDULED_TASKS_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SCHEDULED_TASKS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  function update(updater: (prev: ScheduledTask[]) => ScheduledTask[]) {
    setTasks(prev => {
      const next = updater(prev);
      saveScheduledTasks(next);
      return next;
    });
  }

  return [tasks, update];
}
