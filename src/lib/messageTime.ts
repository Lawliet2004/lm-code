const MS_THRESHOLD = 1e11;
const SECONDS_THRESHOLD = 1e9;
const TURN_TIMESTAMP_GAP_MS = 5 * 60 * 1000;

/** Convert stored Unix epoch timestamps to milliseconds, ignoring synthetic test placeholders. */
export function normalizeEpochMs(timestamp: number | null | undefined): number | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  if (timestamp >= MS_THRESHOLD) return timestamp;
  if (timestamp >= SECONDS_THRESHOLD) return timestamp * 1000;
  return null;
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatClockTime(timestamp: number | null | undefined): string {
  const ms = normalizeEpochMs(timestamp);
  if (ms === null) return '';
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function formatTurnTimestamp(
  timestamp: number | null | undefined,
  now: Date = new Date(),
): string {
  const ms = normalizeEpochMs(timestamp);
  if (ms === null) return '';
  const date = new Date(ms);
  const time = formatClockTime(ms);
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / 86_400_000);
  if (dayDiff === 0) return `Today ${time}`;
  if (dayDiff === 1) return `Yesterday ${time}`;
  const dateLabel =
    date.getFullYear() === now.getFullYear()
      ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return `${dateLabel}, ${time}`;
}

export function shouldShowTurnTimestamp(
  timestamp: number | null | undefined,
  previousTimestamp?: number | null,
): boolean {
  const ms = normalizeEpochMs(timestamp);
  if (ms === null) return false;
  const prevMs = normalizeEpochMs(previousTimestamp);
  if (prevMs === null) return true;
  if (startOfLocalDay(new Date(ms)) !== startOfLocalDay(new Date(prevMs))) return true;
  return ms - prevMs >= TURN_TIMESTAMP_GAP_MS;
}
