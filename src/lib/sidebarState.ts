/** Sidebar preferences kept on this device, and the text formats its rows share. */

export function readCollapsedFolders(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('lmcode-collapsed-folders');
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'boolean'),
    ) as Record<string, boolean>;
  } catch {
    return {};
  }
}

export const MRU_STORAGE_KEY = 'lmcode-project-mru-v1';

export function readProjectMru(): Record<string, number> {
  try {
    const raw = localStorage.getItem(MRU_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

export function newProjectId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the entropy fallback below.
  }
  return `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function formatRelativeTime(timestamp: number, now: number): string {
  if (timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) return '';
  const diff = Math.max(0, now - timestamp);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

const SIDEBAR_LOCALE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
export function formatSidebarTooltipDate(ts: number): string {
  try {
    return SIDEBAR_LOCALE_FORMAT.format(ts);
  } catch {
    return new Date(ts).toLocaleString();
  }
}
