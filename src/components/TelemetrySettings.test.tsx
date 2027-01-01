import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { TelemetrySettings } from './TelemetrySettings';

const calls = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke: calls.invoke }));

it('is off without an address, keeps the key out of sight and reports a test', async () => {
  let view = { on: false, address: '', hasKey: false };
  calls.invoke.mockImplementation(async (name: string, sent: { settings?: object; key?: string }) => {
    if (name === 'telemetry_test') throw new Error('Nothing answers at this address.');
    view = { ...view, ...sent?.settings, ...(sent?.key !== undefined && { hasKey: !!sent.key }) };
    return view;
  });
  render(<TelemetrySettings />);
  expect(await screen.findByRole('switch', { name: 'Send numbers about answers' })).toBeDisabled();
  await userEvent.type(screen.getByRole('textbox', { name: 'Receiver address' }), 'http://localhost:4318{Enter}');
  const on = screen.getByRole('switch', { name: 'Send numbers about answers' });
  await waitFor(() => expect(on).toBeEnabled());
  expect(on).not.toBeChecked();
  await userEvent.click(on);
  await waitFor(() => expect(on).toBeChecked());
  await userEvent.type(screen.getByLabelText('Receiver key', { selector: 'input' }), 'Bearer x{Enter}');
  expect(await screen.findByRole('button', { name: 'Remove key' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Send a test' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Nothing answers');
});
