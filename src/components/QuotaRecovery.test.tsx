import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { quotaReset } from '../lib/usedUp';
import { QuotaRecovery } from './QuotaRecovery';
import type { RunRecord } from '../lib/types';

const api = vi.hoisted(() => ({ getConversationRun: vi.fn(), getPendingTurn: vi.fn(), probeProviderInstance: vi.fn() }));
vi.mock('../lib/api', () => ({ api, errorMessage: String }));
const run: RunRecord = { id: 'failed', conversationId: 'chat', modelProvider: 'work', status: 'failed', createdAt: 1, updatedAt: 2 };
const auth = { email: null, method: null, hint: '', planLabel: null, status: 'authenticated',
  usageWindows: [{ label: 'daily', usedPercent: 100, resetsAt: 80 }, { label: 'weekly', usedPercent: 100, resetsAt: 100 }] };
const onSend = vi.fn(), onSnooze = vi.fn();
const panel = <QuotaRecovery run={run} account="work" blocked={false} onSend={onSend} onSnooze={onSnooze} />;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(60_000);
  api.probeProviderInstance.mockResolvedValue({ instanceId: 'work', auth });
  api.getConversationRun.mockResolvedValue(run);
  api.getPendingTurn.mockResolvedValue(null);
});
afterEach(() => { vi.useRealTimers(); });

it('waits for every exhausted window and requires a known deadline', () => {
  expect(quotaReset(auth, 60_000)).toBe(100_000);
  expect(quotaReset({ ...auth, usageWindows: [{ label: 'weekly', usedPercent: 100 }] }, 0)).toBeNull();
});
it.each(['new run', 'saved input', 'cancel', 'resume'])('checks %s after reload before sending', async action => {
  const first = render(panel);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(screen.getByText('Resume at reset'));
  first.unmount();
  if (action === 'new run') api.getConversationRun.mockResolvedValue({ ...run, id: 'other' });
  if (action === 'saved input') api.getPendingTurn.mockResolvedValue({ id: 'unsent' });
  const second = render(panel);
  if (action === 'cancel') fireEvent.click(screen.getByText('Cancel auto-resume'));
  await act(() => vi.advanceTimersByTimeAsync(40_000));
  second.unmount();
  render(panel);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(onSend).toHaveBeenCalledTimes(action === 'resume' ? 1 : 0);
  expect(api.probeProviderInstance).toHaveBeenCalledTimes(1);
});
