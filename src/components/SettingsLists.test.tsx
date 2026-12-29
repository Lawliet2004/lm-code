import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listPermissionRules: vi.fn(), savePermissionRules: vi.fn(), getHooks: vi.fn(), saveHooks: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (error: unknown) => String(error) }));

import { HooksSettings } from './HooksSettings';
import { PermissionRulesSettings } from './PermissionRulesSettings';

beforeEach(() => vi.resetAllMocks());

it.each([
  ['permission rules', PermissionRulesSettings, api.listPermissionRules, 'Add rule', 'Save rules', 'No rules'],
  ['hooks', HooksSettings, api.getHooks, 'Add hook', 'Save hooks', 'No hooks'],
])('never shows unread %s as an empty list that can be saved', async (what, Page, load, add, save, none) => {
  const user = userEvent.setup();
  load.mockRejectedValueOnce('database is locked');
  render(<Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent(`Could not read your ${what}`);
  expect(screen.queryByText(new RegExp(none))).toBeNull();
  expect(screen.getByRole('button', { name: add })).toBeDisabled();
  expect(screen.getByRole('button', { name: save })).toBeDisabled();

  load.mockResolvedValueOnce([]);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(new RegExp(none))).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: add })).toBeEnabled();
});

it('replaces unreadable rules only when the user starts a new list and saves it', async () => {
  const user = userEvent.setup();
  api.listPermissionRules.mockRejectedValueOnce('Invalid saved rules');
  render(<PermissionRulesSettings />);
  await user.click(await screen.findByRole('button', { name: 'Start a new list' }));
  await user.click(screen.getByRole('button', { name: 'Add rule' }));
  await user.type(screen.getByLabelText('Rule 1 resource'), 'cargo test*');
  expect(api.savePermissionRules).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save rules' }));
  await waitFor(() => expect(api.savePermissionRules).toHaveBeenCalledWith([{ action: 'command', resource: 'cargo test*', effect: 'allow' }]));
});

it('lets a hook timeout be retyped and rejects one out of range', async () => {
  const user = userEvent.setup();
  api.getHooks.mockResolvedValue([{ id: 'h', event: 'pre_tool_use', matcher: '*', command: 'true', timeoutSecs: 30, enabled: true }]);
  render(<HooksSettings />);
  const timeout = await screen.findByLabelText('Hook 1 timeout');
  await user.clear(timeout);
  await user.type(timeout, '900');
  await user.click(screen.getByRole('button', { name: 'Save hooks' }));
  expect(screen.getByRole('alert')).toHaveTextContent('1 to 600 seconds');
  expect(api.saveHooks).not.toHaveBeenCalled();
  await user.clear(timeout);
  await user.type(timeout, '5');
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save hooks' }));
  await waitFor(() => expect(api.saveHooks).toHaveBeenCalledWith([expect.objectContaining({ timeoutSecs: 5 })]));
});
