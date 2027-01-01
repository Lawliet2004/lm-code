import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PermissionRuleView } from '../lib/types';

const mocks = vi.hoisted(() => ({
  listPermissionRules: vi.fn(), savePermissionRules: vi.fn(), tryPermissionRules: vi.fn(),
  getOfflineMode: vi.fn(async () => false), setOfflineMode: vi.fn(async () => {}), securityOverview: vi.fn(), checkVault: vi.fn(), listConnectors: vi.fn(async () => []),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: mocks }));

import { PermissionRulesSettings } from './PermissionRulesSettings';
import { SecuritySettings } from './SecuritySettings';
import type { ProviderConnection } from '../lib/types';

let saved: PermissionRuleView[];
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockClear();
  saved = [{ action: 'command', resource: 'git *', effect: 'allow' }, { action: 'command', resource: 'git push*', effect: 'ask' }];
  mocks.listPermissionRules.mockReset().mockImplementation(async () => saved);
  mocks.savePermissionRules.mockReset().mockImplementation(async (next: PermissionRuleView[]) => { saved = next; });
  mocks.securityOverview.mockResolvedValue({ vault: 'system keyring', savedSecrets: 3, private: true });
});
const pick = async (user: ReturnType<typeof userEvent.setup>, name: string, option: RegExp | string) => {
  await user.click(screen.getByRole('combobox', { name }));
  await user.click(screen.getByRole('option', { name: option }));
};

it('saves every change of a rule at once, in the order that decides', async () => {
  const user = userEvent.setup();
  render(<PermissionRulesSettings />);
  await user.click(await screen.findByRole('button', { name: 'Move rule 2 up' }));
  expect(saved.map(rule => rule.resource)).toEqual(['git push*', 'git *']);
  await pick(user, 'Rule 1 decision', 'Never allow');
  expect(saved[0]).toEqual({ action: 'command', resource: 'git push*', effect: 'deny' });
  // A rule without a pattern is not a rule yet, so nothing is saved for it.
  mocks.savePermissionRules.mockClear();
  await user.click(screen.getByRole('button', { name: 'Add rule' }));
  expect(mocks.savePermissionRules).not.toHaveBeenCalled();
  await pick(user, 'Rule 3 is about', /^the file/);
  expect(saved).toHaveLength(2);
  await user.type(screen.getByRole('textbox', { name: 'Rule 3 pattern' }), '**/.env*{Enter}');
  await waitFor(() => expect(saved[2]).toEqual({ action: 'path', resource: '**/.env*', effect: 'allow' }));
  await user.click(screen.getByRole('button', { name: 'Remove rule 1' }));
  expect(saved.map(rule => rule.resource)).toEqual(['git *', '**/.env*']);
});

it('never shows an unreadable list as an empty one, and puts back what could not be saved', async () => {
  const user = userEvent.setup();
  mocks.listPermissionRules.mockRejectedValueOnce(new Error('Invalid saved permissions.rules'));
  render(<PermissionRulesSettings />);
  expect(await screen.findByText(/Invalid saved permissions.rules/)).toBeInTheDocument();
  expect(screen.queryByText('No rules yet')).toBeNull();
  await user.click(screen.getByRole('button', { name: /again|retry/i }));
  mocks.savePermissionRules.mockRejectedValueOnce(new Error('The disk is full.'));
  await user.click(await screen.findByRole('button', { name: 'Remove rule 1' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
  expect(screen.getAllByRole('textbox', { name: /^Rule . pattern/ })).toHaveLength(2);
});

it('tells what the rules decide, and which one', async () => {
  const user = userEvent.setup();
  mocks.tryPermissionRules.mockImplementation(async (_action: string, text: string, mode: string) => (text.startsWith('git push') ? { effect: 'ask', rule: 1 } : { effect: mode === 'fullAccess' ? 'allow' : 'ask', rule: null }));
  render(<PermissionRulesSettings accessMode="fullAccess" />);
  await user.type(await screen.findByRole('textbox', { name: 'What to try' }), 'git push origin');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('It asks you first because of rule 2.'));
  await user.clear(screen.getByRole('textbox', { name: 'What to try' }));
  await user.type(screen.getByRole('textbox', { name: 'What to try' }), 'ls');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('It runs without asking because no rule matches'));
});

it('offers a start when there are no rules', async () => {
  const user = userEvent.setup();
  saved = [];
  render(<PermissionRulesSettings />);
  await user.click(await screen.findByRole('button', { name: 'Keep out of .env files' }));
  expect(saved).toEqual([{ action: 'path', resource: '**/.env*', effect: 'deny' }]);
});

it('shows the real state of this computer and every place messages can go', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  const providers = [{ id: 'k', name: 'Kimi', apiFormat: 'openai-chat-completions', baseUrl: 'https://api.moonshot.example/v1' }] as unknown as ProviderConnection[];
  mocks.checkVault.mockRejectedValueOnce(new Error('Unlock the keyring first.')).mockResolvedValue(undefined);
  render(<SecuritySettings accessMode="fullAccess" onAccessMode={vi.fn()} busy={false} providers={providers} onNavigate={navigate} />);
  expect(await screen.findByText('Tools run without asking')).toBeInTheDocument();
  expect(await screen.findByText(/^2 rules can still stop them/)).toBeInTheDocument();
  expect(screen.getByText('API provider · api.moonshot.example')).toBeInTheDocument();
  expect(screen.getByText(/Only your account can open them/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByText('Unlock the keyring first.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(await screen.findByText('Checked just now. It works.')).toBeInTheDocument();
  await user.click(await screen.findByRole('switch', { name: 'Offline mode' }));
  expect(mocks.setOfflineMode).toHaveBeenCalledWith(true);
  await user.click(within(screen.getByRole('region', { name: 'Permissions' })).getByRole('button', { name: /^Permission rules/ }));
  expect(navigate).toHaveBeenCalledWith('permission-rules');
});
