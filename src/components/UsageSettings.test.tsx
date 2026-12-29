import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { ProviderConnection } from '../lib/types';
import { axisMax, chartSeries, modelKey, type UsageRow } from '../lib/usage';
import { UsageSettings } from './UsageSettings';

vi.mock('../lib/api', () => ({
  api: { usageHistory: vi.fn(), antigravityUsageLimits: vi.fn() },
  nativeAvailable: true,
  errorMessage: String,
}));

const gemini: UsageRow = {
  time: Date.now(),
  provider: 'antigravity-3',
  driver: 'antigravity',
  model: 'gemini-helium',
  input: null,
  output: null,
  cached: null,
  writes: null,
  complete: true,
};
const kimi = {
  ...gemini,
  provider: 'river-ai',
  driver: null,
  model: 'Kimi',
  input: 90,
  output: 10,
  cached: 0,
};
const river = {
  id: 'river-ai',
  name: 'River AI',
  baseUrl: 'https://river.example/v1',
  models: [{ id: gemini.model }, { id: 'Kimi' }, { id: 'unused-model' }],
} as ProviderConnection;
const hub = {
  refresh: vi.fn(),
  snapshot: {
    statuses: [
      {
        instanceId: 'antigravity-3',
        driver: 'antigravity',
        displayName: 'Antigravity 3',
        enabled: true,
        connected: true,
        auth: { status: 'authenticated' },
      },
      {
        instanceId: 'codex',
        driver: 'codex',
        displayName: 'ChatGPT',
        enabled: true,
        connected: true,
        auth: { status: 'authenticated', usageLabel: '5h 15% used' },
      },
    ],
  },
} as unknown as ProviderHub;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(api.usageHistory).mockResolvedValue([gemini, kimi]);
});

it('shows unmetered Gemini under the original account and limits prices to measured API models', async () => {
  render(<UsageSettings providers={[river]} hub={hub} />);
  const table = await screen.findByRole('table');
  expect(within(table).getByRole('row', { name: /gemini-helium Antigravity 3 1 — —/ })).toBeVisible();
  expect(within(table).getByRole('row', { name: /Kimi River AI 1 100 Unpriced/ })).toBeVisible();
  expect(screen.getByText(/1 turn has no saved/)).toBeVisible();
  expect(screen.queryByText('unused-model')).toBeNull();
  fireEvent.click(screen.getByText('Model prices'));
  expect(screen.getByRole('group', { name: 'Kimi · River AI' })).toBeVisible();
  expect(screen.queryByText(/gemini-helium · River/)).toBeNull();
  const provider = screen.getByRole('combobox', { name: 'Provider' });
  const option = screen.getByRole('option', { name: 'Antigravity 3' }) as HTMLOptionElement;
  fireEvent.change(provider, { target: { value: option.value } });
  expect(screen.queryByText('Model prices')).toBeNull();
  expect(screen.queryByText('Kimi')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tokens' }));
  expect(screen.getByText(/No token counts were saved/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cost' }));
  expect(screen.getByText(/No direct API calls/)).toBeVisible();
  expect(screen.queryByText(/\$0\.00/)).toBeNull();
});

it('does not merge an account with a same-named API model or leak a price outside the date range', async () => {
  const older = { ...kimi, time: Date.now() - 14 * 86400000, model: gemini.model, provider: gemini.provider };
  vi.mocked(api.usageHistory).mockResolvedValue([older, { ...gemini, input: 1000, output: 100 }]);
  localStorage.setItem(
    'lmcode-usage-v1',
    JSON.stringify({ prices: { [modelKey(older)]: { input: 10000, output: 10000 } } }),
  );
  render(<UsageSettings providers={[{ ...river, id: older.provider! }]} hub={hub} />);
  await screen.findByRole('table');
  expect(screen.queryByText('Model prices')).toBeNull();
  fireEvent.change(screen.getByLabelText('Date range'), { target: { value: '30 days' } });
  const table = within(screen.getByRole('table'));
  expect(table.getAllByText(gemini.model)).toHaveLength(2);
  expect(table.getByRole('row', { name: /Antigravity 3/ })).not.toHaveTextContent('$');
  expect(table.getByRole('row', { name: /River AI/ })).toHaveTextContent('$1.00');
  fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'Provider' } });
  expect(screen.getByRole('table', { name: 'Usage by provider' })).toBeVisible();
  expect(screen.getByText('Model prices')).toBeVisible();
});

it('checks the right Antigravity account only in Limits and keeps other quotas separate', async () => {
  vi.mocked(api.antigravityUsageLimits).mockResolvedValue([
    { group: 'Gemini Models', window: 'weekly', remainingFraction: 0.6, resetTime: '2026-12-19T22:00:00Z' },
    { group: 'Gemini Models', window: '5h', remainingFraction: 0, resetTime: null },
  ]);
  render(<UsageSettings providers={[river]} hub={hub} />);
  await screen.findByRole('table');
  expect(api.antigravityUsageLimits).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Limits' }));
  expect(await screen.findByText('60% left')).toBeVisible();
  expect(screen.getByText('0% left')).toBeVisible();
  expect(screen.getByText(/Resets /)).toBeVisible();
  expect(api.antigravityUsageLimits).toHaveBeenCalledWith('antigravity-3');
  expect(screen.getByText('5h 15% used')).toBeVisible();
  expect(screen.queryByText('Model prices')).toBeNull();
  vi.mocked(api.antigravityUsageLimits).mockRejectedValue('Quota check timed out.');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }));
  expect(await screen.findByText('Quota check timed out.')).toBeVisible();
  expect(screen.queryByText('60% left')).toBeNull();
  expect(hub.refresh).toHaveBeenCalled();
  expect(screen.getByText('Monthly targets')).toBeVisible();
});

it('keeps account limits available when local usage history fails', async () => {
  vi.mocked(api.usageHistory).mockRejectedValue('Could not read history.');
  vi.mocked(api.antigravityUsageLimits).mockResolvedValue([]);
  render(<UsageSettings providers={[]} hub={hub} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read history.');
  fireEvent.click(screen.getByRole('button', { name: 'Limits' }));
  expect(await screen.findByText('No quota reported.')).toBeVisible();
  expect(screen.getByText('5h 15% used')).toBeVisible();
});

it('excludes old account and local model turns from API estimates even with a saved price', async () => {
  const account = { ...kimi, driver: undefined, provider: 'antigravity-3' };
  const local = { ...kimi, provider: 'loopback' };
  vi.mocked(api.usageHistory).mockResolvedValue([account, local]);
  localStorage.setItem(
    'lmcode-usage-v1',
    JSON.stringify({
      prices: { [modelKey(account)]: { input: 1, output: 2 }, [modelKey(local)]: { input: 1, output: 2 } },
    }),
  );
  render(
    <UsageSettings
      providers={[{ ...river, id: 'loopback', baseUrl: 'http://localhost:11434/v1' }]}
      hub={hub}
    />,
  );
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Antigravity 3')).toBeVisible();
  expect(table).not.toHaveTextContent('$');
  expect(screen.queryByText('Model prices')).toBeNull();
});

it('shows large totals as K, M or B and explains how much was re-read from cache', async () => {
  const round = { ...kimi, input: 6_000_000, cached: 5_500_000, output: 100_000 };
  vi.mocked(api.usageHistory).mockResolvedValue(
    Array.from({ length: 7 }, (_, i) => ({ ...round, firstInTurn: i === 0 })),
  );
  render(<UsageSettings providers={[river]} hub={hub} />);
  await screen.findByRole('table');
  fireEvent.click(screen.getByRole('button', { name: 'Tokens' }));
  expect(screen.getAllByTitle('42,700,000 tokens')[0]).toHaveTextContent('42.7M');
  expect(screen.getByText(/7 model requests.*90% of these tokens \(38\.5M\).*output: 4\.2M/)).toBeVisible();
});

it('keeps chart colors stable and the axis readable', () => {
  const rows = ['a', 'b', 'b', 'c', 'd', 'e'].map((model) => ({ ...gemini, model }));
  expect(chartSeries(rows)).toHaveLength(4);
  expect(chartSeries(rows)[0]).toBe(modelKey(rows[1]));
  expect([axisMax(42), axisMax(3, 4, true), axisMax(0), axisMax(39_800_000)]).toEqual([60, 4, 4, 40_000_000].map((n, i) => (i === 0 ? 80 : n)));
});
