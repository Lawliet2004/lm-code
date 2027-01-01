import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listPermissionRules: vi.fn(), savePermissionRules: vi.fn(), tryPermissionRules: vi.fn(), getHooks: vi.fn(), saveHooks: vi.fn(), tryHook: vi.fn(), getExecutionConfig: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (error: unknown) => String(error) }));

import { HooksSettings } from './HooksSettings';
import { PermissionRulesSettings } from './PermissionRulesSettings';

beforeEach(() => { vi.resetAllMocks(); api.getExecutionConfig.mockResolvedValue({ bash: { enabled: true } }); });

it.each([
  ['permission rules', PermissionRulesSettings, api.listPermissionRules, 'Add rule', 'No rules'],
  ['hooks', HooksSettings, api.getHooks, 'Add hook', 'No hooks'],
])('never shows unread %s as an empty list that can be saved', async (what, Page, load, add, none) => {
  const user = userEvent.setup();
  load.mockRejectedValueOnce('database is locked');
  render(<Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent(`Could not read your ${what}`);
  expect(screen.queryByText(new RegExp(none))).toBeNull();
  expect(screen.getByRole('button', { name: add })).toBeDisabled();

  load.mockResolvedValueOnce([]);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(new RegExp(none))).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: add })).toBeEnabled();
});

it('replaces unreadable rules only when the user starts a new list and writes one', async () => {
  const user = userEvent.setup();
  api.listPermissionRules.mockRejectedValueOnce('Invalid saved rules');
  render(<PermissionRulesSettings />);
  await user.click(await screen.findByRole('button', { name: 'Start a new list' }));
  await user.click(screen.getByRole('button', { name: 'Add rule' }));
  expect(api.savePermissionRules).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText('Rule 1 pattern'), 'cargo test*{Enter}');
  await waitFor(() => expect(api.savePermissionRules).toHaveBeenCalledWith([{ action: 'command', resource: 'cargo test*', effect: 'allow' }]));
});

const saved = { id: 'h', event: 'pre_tool_use' as const, matcher: '*', command: 'true', timeoutSecs: 30, enabled: true };

it('saves each part of a hook when it is finished, and never one without a command', async () => {
  const user = userEvent.setup();
  api.getHooks.mockResolvedValue([saved]);
  render(<HooksSettings />);
  const timeout = await screen.findByLabelText('Hook 1 timeout');
  await user.clear(timeout);
  await user.type(timeout, '5{Enter}');
  await waitFor(() => expect(api.saveHooks).toHaveBeenLastCalledWith([{ ...saved, timeoutSecs: 5 }]));
  await user.click(screen.getByRole('button', { name: 'Add hook' }));
  await user.click(screen.getByRole('switch', { name: 'Hook 1 on' }));
  await waitFor(() => expect(api.saveHooks).toHaveBeenLastCalledWith([{ ...saved, timeoutSecs: 5, enabled: false }]));
  await user.click(screen.getByRole('combobox', { name: 'Hook 2 event' }));
  await user.click(screen.getByRole('option', { name: /^When an answer is done/ }));
  expect(screen.queryByLabelText('Hook 2 tool')).toBeNull();
  await user.type(screen.getByLabelText('Hook 2 command'), './notify.sh');
  await user.tab();
  await waitFor(() => expect(api.saveHooks).toHaveBeenLastCalledWith([expect.anything(), expect.objectContaining({ event: 'run_finished', command: './notify.sh' })]));
});

it('tells what a hook would do, and why it does nothing', async () => {
  const user = userEvent.setup();
  api.getHooks.mockResolvedValue([saved]);
  api.tryHook.mockResolvedValueOnce({ code: 2, stdout: '', stderr: 'Leave migrations alone.', millis: 12, input: { event: 'pre_tool_use' } });
  const { unmount } = render(<HooksSettings />);
  await user.click(await screen.findByRole('button', { name: 'Try hook 1' }));
  expect(await screen.findByText('It would stop the call.')).toBeVisible();
  expect(screen.getByText('Leave migrations alone.')).toBeVisible();
  unmount();
  api.getExecutionConfig.mockResolvedValue({ bash: { enabled: false } });
  const navigate = vi.fn();
  render(<HooksSettings onNavigate={navigate} />);
  await user.click(await screen.findByRole('button', { name: 'Open Execution' }));
  expect(navigate).toHaveBeenCalledWith('execution');
  expect(screen.getByRole('button', { name: 'Try hook 1' })).toBeDisabled();
});
