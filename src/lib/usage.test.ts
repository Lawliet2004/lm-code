import { expect, it } from 'vitest';
import { defaultRates, modelKey, periodStart, summarize, timeBuckets, type UsageRow } from './usage';

const row: UsageRow = {
  time: 1,
  provider: 'api',
  model: 'gpt-4o',
  input: 1000000,
  cached: 600000,
  writes: 100000,
  output: 50000,
  complete: true,
};

it('charges each reported token once and keeps write costs separate', () => {
  const { total } = summarize(
    [row],
    () => ({ input: 2, cached: 0.2, writes: 3, output: 10 }),
    (r) => r.model,
  );
  expect(total.tokens).toBe(1050000);
  expect(total.counts.input).toBe(300000);
  expect(total.cost).toBeCloseTo(1.52, 10);
  expect(total.savings).toBeCloseTo(1.08, 10);
});
it('counts missing rates separately from zero prices and does not round per request', () => {
  const { total } = summarize(
    Array(1000).fill({ ...row, input: 1, cached: 1, output: 2, writes: 1 }),
    () => ({ output: 0.1 }),
    (r) => r.model,
  );
  expect(total.missing).toBe(1000);
  expect(total.incomplete).toBe(1000);
  expect(total.cost).toBeCloseTo(0.0002, 10);
  expect(
    summarize(
      [row],
      () => ({ input: 0, cached: 0, output: 0 }),
      (r) => r.model,
    ).total.missing,
  ).toBe(100000);
});
it('uses standard prices only for the matching endpoint and applies long context per request', () => {
  expect(defaultRates(row, 'https://api.openai.com.example.org')).toEqual({});
  const url = 'https://api.openai.com/v1';
  expect(defaultRates(row, url).cached).toBe(1.25);
  expect(defaultRates({ ...row, pricing: 'custom' }, url)).toEqual({});
  expect(defaultRates({ ...row, pricing: 'openai' }, 'https://river.example/v1').cached).toBe(1.25);
  const long = { ...row, model: 'gpt-6.3-astra' };
  expect(defaultRates({ ...long, input: 272000 }, url).input).toBe(8);
  expect(defaultRates({ ...long, input: 272001 }, url).output).toBe(60);
});

it('counts multi-round turns once and does not turn missing measurements into zero-dollar usage', () => {
  const unreported = {
    ...row,
    provider: 'antigravity-3',
    driver: 'antigravity',
    model: 'gemini-helium',
    input: null,
    output: null,
    cached: null,
    writes: null,
  };
  const subscription = { ...row, driver: 'codex' };
  const { total, groups } = summarize(
    [unreported, row, { ...row, firstInTurn: false }, subscription],
    () => ({ input: 1, cached: 1, writes: 1, output: 1 }),
    modelKey,
  );
  expect(total.turns).toBe(3);
  expect(total.unreported).toBe(1);
  expect(total.tokens).toBe(3150000);
  expect(total.apiTokens).toBe(2100000);
  expect(total.cost).toBeCloseTo(2.1);
  expect(groups.size).toBe(3);
  expect(defaultRates(subscription, 'https://api.openai.com/v1')).toEqual({});
  expect(groups.get(modelKey(unreported))?.missing).toBe(0);
});

it('groups a rolling day into 24 hours, including both range boundaries', () => {
  const now = new Date(2026, 11, 19, 13, 21).getTime();
  const start = periodStart(now, 'Past 24h');
  const { times, key } = timeBuckets(start, now, true);
  expect(times).toHaveLength(24);
  expect(key({ ...row, time: start })).toBe(String(times[0]));
  expect(key({ ...row, time: now })).toBe(String(times[23]));
  const week = timeBuckets(periodStart(now, '7 days'), now, false);
  expect(week.times).toHaveLength(7);
  expect(week.key({ ...row, time: now })).toBe(String(week.times[6]));
});
