import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ExecutionConfig } from '../lib/types';

const api = vi.hoisted(() => ({ getExecutionConfig: vi.fn(), saveExecutionConfig: vi.fn(), detectInterpreters: vi.fn(), testInterpreter: vi.fn() }));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
import { ExecutionSettings, mergeVariables, version } from './ExecutionSettings';

const policy = { enabled: true, timeoutSeconds: 60, workingDirectory: '', environment: {}, alwaysAsk: false };
const config: ExecutionConfig = { pythonPath: '/usr/bin/python3', nodePath: '/old/node', powershellPath: '', bashPath: '/bin/bash', bash: { ...policy, environment: { MODE: 'test', LANG: 'C' } }, python: { ...policy, environment: { MODE: 'test' } }, pythonVenv: '' };
const saved = () => api.saveExecutionConfig.mock.lastCall![0] as ExecutionConfig;
beforeEach(() => {
  api.getExecutionConfig.mockReset().mockResolvedValue(config);
  api.saveExecutionConfig.mockReset().mockResolvedValue(undefined);
  api.testInterpreter.mockReset().mockImplementation(async (path: string) => { if (path.startsWith('/old')) throw new Error('Interpreter path must point to an existing executable.'); return 'Python 3.14.1'; });
  api.detectInterpreters.mockReset().mockResolvedValue({ ...config, nodePath: '/usr/bin/node' });
});
const ready = async () => { render(<ExecutionSettings />); await waitFor(() => expect(screen.getByRole('switch', { name: 'Let models run commands' })).toBeEnabled()); };

it('reads a version out of what a program says', () => {
  expect(['Python 3.14.1', 'v24.3.0', 'GNU bash, version 5.3.3(1)-release (x86_64)\nCopyright', '7.5'].map(version)).toEqual(['3.14.1', '24.3.0', '5.3.3', '7.5']);
});

it('shows which programs work and replaces only a broken one', async () => {
  const user = userEvent.setup();
  await ready();
  expect(await screen.findByText('Does not start')).toBeInTheDocument();
  expect(screen.getAllByText('3.14.1')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Find them' }));
  expect(await screen.findByText('Found Node.js.')).toBeInTheDocument();
  expect(saved()).toEqual({ ...config, nodePath: '/usr/bin/node' });
  await waitFor(() => expect(screen.queryByText('Does not start')).toBeNull());
});

it('saves each change and puts back what was refused', async () => {
  const user = userEvent.setup();
  await ready();
  await user.click(screen.getByRole('switch', { name: 'Ask every time for Python' }));
  expect(saved().python).toMatchObject({ alwaysAsk: true, environment: { MODE: 'test' } });
  expect(saved().bash).toMatchObject({ alwaysAsk: false });
  const stop = screen.getByRole('spinbutton', { name: 'Stop Python after' });
  await user.clear(stop);
  await user.type(stop, '500{Enter}');
  expect(saved().python!.timeoutSeconds).toBe(90);
  api.saveExecutionConfig.mockRejectedValueOnce(new Error('Wait for the model operation to finish.'));
  await user.click(screen.getByRole('switch', { name: 'Let models run commands' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Wait for the model operation to finish.');
  expect(screen.getByRole('switch', { name: 'Let models run commands' })).toBeChecked();
});

it('keeps one list of variables for both kinds of program', async () => {
  expect(mergeVariables({ A: '1', B: '2' }, { A: '1', B: '3' })).toEqual([{ name: 'A', value: '1', for: 'both' }, { name: 'B', value: '2', for: 'bash' }, { name: 'B', value: '3', for: 'python' }]);
  const user = userEvent.setup();
  await ready();
  const list = () => within(screen.getByRole('region', { name: 'Environment variables' }));
  expect(await list().findAllByRole('listitem')).toHaveLength(2);
  await user.click(within(screen.getByRole('radiogroup', { name: 'LANG is for' })).getByRole('radio', { name: 'Both' }));
  expect(saved().python!.environment).toEqual({ MODE: 'test', LANG: 'C' });
  api.saveExecutionConfig.mockClear();
  await user.click(screen.getByRole('button', { name: 'Add variable' }));
  expect(api.saveExecutionConfig).not.toHaveBeenCalled();
  const name = list().getAllByRole('textbox', { name: 'Name' })[2];
  await user.type(name, '2FAST{Enter}');
  expect(list().getByRole('alert')).toHaveTextContent('start with a letter');
  await user.clear(name);
  await user.type(name, 'MODE{Enter}');
  expect(list().getByRole('alert')).toHaveTextContent('already in the list');
  await user.clear(name);
  await user.type(name, 'CI{Enter}');
  await user.type(screen.getByRole('textbox', { name: 'Value of CI' }), 'true{Enter}');
  expect(saved().bash!.environment).toEqual({ MODE: 'test', LANG: 'C', CI: 'true' });
  await user.click(screen.getByRole('button', { name: 'Remove MODE' }));
  expect(saved().python!.environment).toEqual({ LANG: 'C', CI: 'true' });
});
