import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAutoSync } from './gitSync';
import { setPace, useOnBattery } from './pace';

const calls = vi.hoisted(() => ({ powerSource: vi.fn(async (): Promise<boolean | null> => false), getOfflineMode: vi.fn(async () => false) }));
vi.mock('./api', async original => ({ ...await original<object>(), nativeAvailable: true, api: calls }));
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); calls.powerSource.mockResolvedValue(false); });
afterEach(() => { setPace('auto'); vi.useRealTimers(); });

const run = vi.fn(async () => {});
function View() { useAutoSync(run, 30_000); return <p>{String(useOnBattery())}</p>; }
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('looks less often on battery, and at once as before when plugged in again', async () => {
  run.mockClear();
  render(<View />);
  await pass(60_000);
  expect(run).toHaveBeenCalledTimes(2);
  calls.powerSource.mockResolvedValue(true);
  await pass(60_000);
  expect(screen.getByText('true')).toBeVisible();
  run.mockClear();
  await pass(119_000);
  expect(run).toHaveBeenCalledTimes(0);
  await pass(2_000);
  expect(run).toHaveBeenCalledTimes(1);
  act(() => setPace('full'));
  await pass(30_500);
  expect(run).toHaveBeenCalledTimes(2);
});
