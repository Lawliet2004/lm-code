import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ maintenance: vi.fn(), showNotification: vi.fn(async () => {}) }));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: mocks }));

import { appSettings } from '../lib/appSettings';
import { formatDateTime, formatTime } from '../lib/clock';
import { notify, plainText } from '../lib/notify';
import { GeneralSettings } from './GeneralSettings';

const saved = { awake: 'working', screen: false, emptyTrash: null, trashArchived: null, compact: true, continueThreads: false, closeToTray: false };
beforeEach(() => {
  localStorage.clear();
  mocks.maintenance.mockReset().mockResolvedValue({ settings: saved });
  mocks.showNotification.mockClear();
});

it('saves how LM Code gets attention and when it asks first', async () => {
  const user = userEvent.setup();
  const onPage = vi.fn();
  render(<GeneralSettings onPage={onPage} />);
  await user.click(await screen.findByRole('switch', { name: 'Keep running without a window' }));
  expect(mocks.maintenance).toHaveBeenLastCalledWith({ ...saved, closeToTray: true });
  const ready = screen.getByRole('radiogroup', { name: 'A response is ready' });
  await user.click(ready.querySelectorAll('button')[0]);
  await user.click(screen.getByRole('switch', { name: 'Ask before moving a thread to Trash' }));
  expect(appSettings()).toMatchObject({ notifyDone: 'never', askTrash: true, askQuit: true });
  await user.click(screen.getByRole('button', { name: 'Reset a response is ready to default' }));
  expect(appSettings().notifyDone).toBe('away');
  await user.click(screen.getByRole('button', { name: 'Send a test' }));
  expect(await screen.findByText(/^Sent\./)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Threads/ }));
  expect(onPage).toHaveBeenCalledWith('threads');
});

it('puts a rejected choice back and says why', async () => {
  const user = userEvent.setup();
  render(<GeneralSettings onPage={vi.fn()} />);
  const tray = await screen.findByRole('switch', { name: 'Keep running without a window' });
  mocks.maintenance.mockRejectedValueOnce(new Error('The disk is full.'));
  await user.click(tray);
  expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
  await waitFor(() => expect(tray).not.toBeChecked());
});

it('changes every time in the app', async () => {
  const user = userEvent.setup();
  const evening = new Date(2026, 11, 31, 19, 5);
  expect(formatTime(evening)).toBe('19:05');
  render(<GeneralSettings onPage={vi.fn()} />);
  await user.click(screen.getByRole('radio', { name: '12-hour' }));
  expect(formatTime(evening)).toMatch(/^0?7:05\sPM$/i);
  expect(formatDateTime(evening)).toMatch(/Dec.*7:05\sPM$/i);
  expect(formatTime(Number.NaN)).toBe('');
});

it('notifies only when nobody looks at the thread, and keeps the answer private', () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const about = { title: 'A response is ready', body: 'Fix the cart', text: '## Done\n- **All** tests pass', thread: 't1' };
  expect(notify('done', { ...about, shown: true })).toBe(false);
  expect(notify('done', { ...about, shown: false })).toBe(true);
  expect(mocks.showNotification).toHaveBeenLastCalledWith('A response is ready', 'Fix the cart', 't1', false);
  focus.mockReturnValue(false);
  localStorage.setItem('lmcode.appSettings.v1', JSON.stringify({ notifyText: true, notifyFailed: 'never' }));
  expect(notify('needed', { ...about, shown: true })).toBe(true);
  expect(mocks.showNotification).toHaveBeenLastCalledWith('A response is ready', 'Fix the cart\nDone All tests pass', 't1', true);
  expect(notify('failed', { ...about, shown: false })).toBe(false);
  expect(plainText(`Read [the docs](https://example.com) \`now\`\n\`\`\`js\ncode\n\`\`\`\n${'x'.repeat(300)}`)).toHaveLength(160);
  focus.mockRestore();
});
