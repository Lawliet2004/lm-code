// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DriverDescriptor, ProviderInstanceConfig, ProviderInstanceStatus, RegistryAgent } from '../../lib/types';

const mocks = vi.hoisted(() => ({
  agents: vi.fn(), install: vi.fn(), cancel: vi.fn(), signIn: vi.fn(),
  progress: undefined as undefined | ((event: { id: string; phase: string; percent?: number }) => void),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('../../lib/api', () => ({
  errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error),
  api: {
    acpRegistryAgents: mocks.agents, acpRegistryInstall: mocks.install, acpRegistryCancel: mocks.cancel, acpSignIn: mocks.signIn,
    onAcpRegistryProgress: (handler: typeof mocks.progress) => { mocks.progress = handler; return Promise.resolve(() => { mocks.progress = undefined; }); },
  },
}));

import { AddProviderModal } from './AddProviderModal';
import { ProviderAuthSection } from './ProviderAuthSection';

const agent = (id: string, more: Partial<RegistryAgent> = {}): RegistryAgent => ({
  id, name: id, version: '2.0.0', description: '', website: null, license: null, runner: 'npx', from: `${id}@2.0.0`,
  checked: true, problem: null, builtIn: null, accounts: [], ...more,
});
const driver = (kind: string, defaultHomeDir = ''): DriverDescriptor => ({
  kind: kind as DriverDescriptor['kind'], displayName: kind, shortDescription: '', protocolLabel: 'ACP', defaultBinary: kind, defaultHomeDir,
  supportsMultipleInstances: true, supportsShadowHome: false, supportsInAppAuth: true, featured: false, safetyNote: 'Note.', runtimeFields: [], envFields: [],
});
const row = (name: string) => within(screen.getByText(name).closest('li')!);

beforeEach(() => {
  mocks.agents.mockResolvedValue([
    agent('gemini', { description: 'By Google' }),
    agent('goose', { runner: 'download', from: 'github.com', checked: false, accounts: [{ id: 'acp', name: 'Goose', version: '1.0.0' }] }),
    agent('needs-uv', { runner: 'uvx', problem: 'Install uv first.' }),
    agent('cursor', { builtIn: 'cursor' }),
  ]);
  mocks.cancel.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function open(onInstalled = vi.fn()) {
  render(<AddProviderModal drivers={[driver('fx', '~/.fx'), driver('cursor')]} busy={false} onClose={vi.fn()} onCreate={vi.fn()} onInstalled={onInstalled} />);
  expect(mocks.agents).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /More agents/ }));
  await screen.findByText('gemini');
  return onInstalled;
}

it('says how each agent would start and what cannot be checked', async () => {
  await open();
  expect(row('goose').getByText(/github\.com · No checksum/)).toBeTruthy();
  expect(row('gemini').queryByText(/checksum/)).toBeNull();
  expect(row('needs-uv').getByText('Install uv first.')).toBeTruthy();
  expect((row('needs-uv').getByRole('button', { name: 'Add needs-uv' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'google' } });
  expect(screen.queryByText('goose')).toBeNull();
  expect(screen.getByText('gemini')).toBeTruthy();
});

it('leads to the built-in connection, which explains its single sign-in', async () => {
  await open();
  fireEvent.click(row('cursor').getByRole('button', { name: 'Use built-in' }));
  expect(screen.getByRole('radio', { name: /cursor/ }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText(/keeps one sign-in on this computer/)).toBeTruthy();
  expect(screen.queryByLabelText('New provider home directory')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /fx/ }));
  expect(screen.getByLabelText('New provider home directory')).toBeTruthy();
});

it('shows progress of its own download only, and can cancel it', async () => {
  let fail!: (error: Error) => void;
  mocks.install.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  const installed = await open();
  fireEvent.click(row('gemini').getByRole('button', { name: 'Add gemini' }));
  const [task, id, account] = mocks.install.mock.calls[0];
  expect([id, account]).toEqual(['gemini', undefined]);
  mocks.progress?.({ id: 'another window', phase: 'download', percent: 90 });
  mocks.progress?.({ id: task, phase: 'download', percent: 45 });
  expect(await row('gemini').findByText('Downloading 45%')).toBeTruthy();
  fireEvent.click(row('gemini').getByRole('button', { name: 'Cancel' }));
  expect(mocks.cancel).toHaveBeenCalledWith(task);
  fail(new Error('Cancelled.'));
  expect(await row('gemini').findByRole('button', { name: 'Add gemini' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(installed).not.toHaveBeenCalled();
});

it('updates the account that has an older version', async () => {
  mocks.install.mockResolvedValue({ config: {}, statuses: [] });
  const installed = await open();
  fireEvent.click(row('goose').getByRole('button', { name: 'Update' }));
  await waitFor(() => expect(installed).toHaveBeenCalled());
  expect(mocks.install.mock.calls[0].slice(1)).toEqual(['goose', 'acp']);
  expect(installed.mock.calls[0][2]).toBe('acp');
});

function signIn(onRetry = vi.fn()) {
  const status = {
    installed: true, error: null, auth: {
      status: 'unauthenticated', hint: 'Sign in to use this agent.', email: null, planLabel: null, method: null, methods: [
        { id: 'google', name: 'Log in with Google', description: '', kind: 'agent', vars: [] },
        { id: 'setup', name: 'Setup', description: '', kind: 'terminal', vars: [] },
        { id: 'key', name: 'API key', description: '', kind: 'key', vars: ['GEMINI_API_KEY'] },
      ],
    },
  } as unknown as ProviderInstanceStatus;
  render(<ProviderAuthSection instance={{ id: 'acp', driver: 'acp', enabled: true } as ProviderInstanceConfig} status={status} authFlow={undefined}
    testResult={undefined} nativeAvailable testing={false} authBusy={false} onAuthorize={vi.fn()} onOpenTerminalAuth={vi.fn()} onCancelAuth={vi.fn()}
    onLogout={vi.fn()} onTest={vi.fn()} onRetry={onRetry} onOpenUrl={vi.fn()} />);
  return onRetry;
}

it('offers the ways to sign in that the agent has', async () => {
  mocks.signIn.mockResolvedValue('');
  const retry = signIn();
  expect(screen.queryByRole('button', { name: /Authorize/ })).toBeNull();
  expect(screen.getByText(/add GEMINI_API_KEY under Environment/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Log in with Google: sign in' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(mocks.signIn.mock.calls[0].slice(1)).toEqual(['acp', 'google']);
});

it('waits for a terminal instead of claiming success, and shows failures', async () => {
  mocks.signIn.mockResolvedValueOnce('Opened xterm to sign in.').mockRejectedValueOnce(new Error('No terminal found.'));
  const retry = signIn();
  const button = screen.getByRole('button', { name: 'Setup: open terminal' });
  fireEvent.click(button);
  expect(await screen.findByText('Opened xterm to sign in.')).toBeTruthy();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
  expect(retry).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Setup: open terminal' }));
  expect((await screen.findByRole('alert')).textContent).toBe('No terminal found.');
});
