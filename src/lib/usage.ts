import { formatDriverLabel, resolveApiProviderBrand } from './providerHub';
import { isLoopbackBaseUrl, isSubscriptionFormat } from './providers';
import type { ProviderConnection, ProviderHubSnapshot } from './types';

export interface UsageRow {
  time: number;
  provider: string | null;
  /** Account driver captured at turn start. Direct API calls have no driver. */
  driver?: string | null;
  pricing?: 'openai' | 'custom' | 'none' | null;
  firstInTurn?: boolean;
  model: string;
  input: number | null;
  cached: number | null;
  writes: number | null;
  output: number | null;
  complete: boolean;
}

export interface QuotaWindow {
  group: string;
  window: string;
  remainingFraction: number;
  resetTime: string | null;
}

export const categories = ['input', 'cached', 'output', 'writes'] as const;
export type Category = (typeof categories)[number];
export type Rates = Partial<Record<Category, number>>;
export type Prices = Record<string, Rates>;
export const isApi = (row: UsageRow) => !!row.provider && !row.driver && row.pricing !== 'none';
export const providerKey = (row: UsageRow) => JSON.stringify([row.driver ?? null, row.provider]);
// Preserve existing direct API price overrides. A hub account and a direct
// provider can have the same ID, and can both serve the same model.
export const modelKey = (row: UsageRow) =>
  JSON.stringify(row.driver ? [row.driver, row.provider, row.model] : [row.provider, row.model]);

/** Only IDs on the original turn identify a provider. A model catalog
 * describes availability and must never be used to assign history. */
export function usageSources(
  rows: UsageRow[],
  providers: ProviderConnection[],
  snapshot: ProviderHubSnapshot | null,
) {
  const connections = new Map(providers.map((p) => [p.id, p]));
  const sources = new Map<string, { name: string; icon: string }>();
  const history = rows.map((saved) => {
    const id = saved.provider;
    const connection = id ? connections.get(id) : undefined;
    // Previous app versions returned just the instance ID.
    const legacyDriver =
      saved.driver === undefined && !connection
        ? snapshot?.statuses.find((s) => s.instanceId === id)?.driver
        : undefined;
    const row = legacyDriver ? { ...saved, driver: legacyDriver } : saved;
    const key = providerKey(row);
    if (!sources.has(key)) {
      if (row.driver) {
        const instance = snapshot?.config?.instances.find((p) => p.id === id && p.driver === row.driver);
        const status = snapshot?.statuses.find((s) => s.instanceId === id && s.driver === row.driver);
        const fallback = id && id !== row.driver ? id : formatDriverLabel(row.driver);
        sources.set(key, {
          name: instance?.displayName || status?.displayName || fallback,
          icon: row.driver,
        });
      } else if (id) {
        sources.set(key, { name: connection?.name || id, icon: resolveApiProviderBrand(connection) });
      } else {
        sources.set(key, { name: 'Local', icon: 'lmcode' });
      }
    }
    // Older turns predate the pricing field. Exclude known non-API connections.
    if (
      !row.driver &&
      row.pricing == null &&
      connection &&
      (isSubscriptionFormat(connection.apiFormat) || isLoopbackBaseUrl(connection.baseUrl))
    ) {
      return { ...row, pricing: 'none' as const };
    }
    return row;
  });
  const defaults = (row: UsageRow) => defaultRates(row, connections.get(row.provider ?? '')?.baseUrl);
  return { history, sources, defaults };
}

// Standard USD per million text tokens. https://developers.openai.com/api/docs/pricing
const standard = new Map<string, [number, number, number]>([
  ['gpt-5.4', [2.5, 0.25, 15]],
  ['gpt-5.3-codex', [1.75, 0.175, 14]],
  ['gpt-5.2', [1.75, 0.175, 14]],
  ['gpt-5', [1.25, 0.125, 10]],
  ['gpt-5-mini', [0.25, 0.025, 2]],
  ['gpt-4.1', [2, 0.5, 8]],
  ['gpt-4o', [2.5, 1.25, 10]],
  ['gpt-4o-mini', [0.15, 0.075, 0.6]],
  ['gpt-6.3-astra', [8, 0.4, 40]],
  ['gpt-6.2-sol', [2, 0.1, 10]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6-luna', [0.1, 0.01, 0.5]],
]);

export function defaultRates(row: UsageRow, baseUrl?: string): Rates {
  if (!isApi(row)) return {};
  const rates = standard.get(row.model);
  const official =
    row.pricing == null
      ? !!baseUrl && /^https:\/\/api\.openai\.com(?:\/|$)/i.test(baseUrl)
      : row.pricing === 'openai';
  if (!rates || !official) return {};
  const [input, cached, output] = rates;
  const long = (row.model.startsWith('gpt-6') || row.model === 'gpt-5.4') && (row.input ?? 0) > 272000;
  return long ? { input: input * 2, cached: cached * 2, output: output * 1.5 } : { input, cached, output };
}

export function emptyTotals() {
  return {
    turns: 0,
    /** Model calls. One turn makes many, and each re-sends the conversation. */
    requests: 0,
    unreported: 0,
    apiTokens: 0,
    apiUnreported: 0,
    tokens: 0,
    cost: 0,
    savings: 0,
    missing: 0,
    incomplete: 0,
    unknownCache: 0,
    counts: { input: 0, cached: 0, output: 0, writes: 0 },
    apiCounts: { input: 0, cached: 0, output: 0, writes: 0 },
    unpriced: { input: 0, cached: 0, output: 0, writes: 0 },
    costs: { input: 0, cached: 0, output: 0, writes: 0 },
  };
}
export type Totals = ReturnType<typeof emptyTotals>;

export function addUsage(sum: Totals, row: UsageRow, rates: Rates) {
  if (row.firstInTurn !== false) sum.turns++;
  const api = isApi(row);
  if (row.input == null && row.output == null && row.cached == null && row.writes == null) {
    sum.unreported++;
    if (api) sum.apiUnreported++;
    return;
  }
  sum.requests++;
  const cached = row.cached ?? 0;
  const writes = row.writes ?? 0;
  const input = row.input ?? cached + writes;
  const output = row.output ?? 0;
  const invalid = cached + writes > input;
  if (!row.complete || row.input == null || row.output == null || invalid) sum.incomplete++;
  if (row.cached == null && input > writes) sum.unknownCache++;
  // Input counters include cache reads and creations. Never charge either twice.
  const counts = invalid
    ? { input, cached: 0, writes: 0, output }
    : { input: input - cached - writes, cached, writes, output };
  sum.tokens += input + output;
  if (api) sum.apiTokens += input + output;
  for (const key of categories) {
    sum.counts[key] += counts[key];
    if (!api || !counts[key]) continue;
    sum.apiCounts[key] += counts[key];
    const price = invalid && key === 'input' ? undefined : rates[key];
    if (price == null || price < 0 || !Number.isFinite(price)) {
      sum.missing += counts[key];
      sum.unpriced[key] += counts[key];
      continue;
    }
    const cost = (counts[key] * price) / 1_000_000;
    sum.costs[key] += cost;
    sum.cost += cost;
  }
  if (api && !invalid && rates.input != null && rates.cached != null)
    sum.savings += (cached * (rates.input - rates.cached)) / 1_000_000;
}

export function summarize(
  rows: UsageRow[],
  rates: (row: UsageRow) => Rates,
  group: (row: UsageRow) => string,
) {
  const total = emptyTotals();
  const groups = new Map<string, Totals>();
  for (const row of rows) {
    const key = group(row);
    const entry = groups.get(key) ?? emptyTotals();
    const price = rates(row);
    addUsage(total, row, price);
    addUsage(entry, row, price);
    groups.set(key, entry);
  }
  return { total, groups };
}

export const CHART_SERIES = 4;

/** Top of a readable axis: 1, 2, 2.5 or 5 times a power of ten per gridline. */
export function axisMax(max: number, lines = 4, whole = false) {
  if (!(max > 0)) return lines;
  const raw = max / lines;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(n => n * unit).find(n => n >= raw * (1 - 1e-9) && (!whole || Number.isInteger(n)));
  return (step ?? Math.ceil(raw)) * lines;
}

/** The models that get their own chart color, by all-time activity, so a
 * filter or date range never repaints them. The rest share "Other". */
export function chartSeries(history: UsageRow[]) {
  const size = new Map<string, number>();
  for (const row of history) {
    const key = modelKey(row);
    size.set(key, (size.get(key) ?? 0) + (row.firstInTurn === false ? 0 : 1));
  }
  return [...size].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, CHART_SERIES).map(([key]) => key);
}

export const periods = ['Past 24h', '7 days', '30 days', '90 days'] as const;
export type Period = (typeof periods)[number];

export function periodStart(now: number, period: Period | 'Month') {
  if (period === 'Past 24h') return now - 86_400_000;
  const start = new Date(now);
  start.setDate(period === 'Month' ? 1 : start.getDate() - parseInt(period) + 1);
  return start.setHours(0, 0, 0, 0);
}

export function timeBuckets(start: number, now: number, hourly: boolean) {
  const times: number[] = [];
  const date = new Date(start);
  while (+date < now || (!hourly && +date === now)) {
    times.push(+date);
    if (hourly) date.setTime(+date + 3_600_000);
    else date.setDate(date.getDate() + 1);
  }
  const key = (row: UsageRow) =>
    hourly
      ? String(times[Math.min(23, Math.floor((row.time - start) / 3_600_000))])
      : String(new Date(row.time).setHours(0, 0, 0, 0));
  return { times, key };
}
