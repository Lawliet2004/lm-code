export interface UsageRow {
  time: number;
  provider: string | null;
  model: string;
  input: number | null;
  cached: number | null;
  writes: number | null;
  output: number | null;
  complete: boolean;
}

export const categories = ['input', 'cached', 'output', 'writes'] as const;
export type Category = (typeof categories)[number];
export type Rates = Partial<Record<Category, number>>;
export type Prices = Record<string, Rates>;
export const modelKey = (row: UsageRow) => JSON.stringify([row.provider, row.model]);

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

export function defaultRates(row: UsageRow, baseUrl?: string, codex = false): Rates {
  if (row.provider === null) return { input: 0, cached: 0, output: 0, writes: 0 };
  const rates = standard.get(row.model);
  if (!rates || (!codex && (!baseUrl || !/^https:\/\/api\.openai\.com(?:\/|$)/i.test(baseUrl)))) return {};
  const [input, cached, output] = rates;
  const long = (row.model.startsWith('gpt-6') || row.model === 'gpt-5.4') && (row.input ?? 0) > 272000;
  return long ? { input: input * 2, cached: cached * 2, output: output * 1.5 } : { input, cached, output };
}

export function emptyTotals() {
  return {
    tokens: 0,
    cost: 0,
    savings: 0,
    missing: 0,
    incomplete: 0,
    unknownCache: 0,
    counts: { input: 0, cached: 0, output: 0, writes: 0 },
    unpriced: { input: 0, cached: 0, output: 0, writes: 0 },
    costs: { input: 0, cached: 0, output: 0, writes: 0 },
  };
}
export type Totals = ReturnType<typeof emptyTotals>;

export function addUsage(sum: Totals, row: UsageRow, rates: Rates) {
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
  for (const key of categories) {
    sum.counts[key] += counts[key];
    if (!counts[key]) continue;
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
  if (!invalid && rates.input != null && rates.cached != null)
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
