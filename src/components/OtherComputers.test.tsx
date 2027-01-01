import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Tunnel } from '../lib/tunnels';

const api = vi.hoisted(() => ({ tunnels: vi.fn(), onTunnelsChanged: vi.fn() }));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { readPorts } from '../lib/tunnels';
import { OtherComputers } from './OtherComputers';

const studio: Tunnel = { id: 's', name: 'studio', host: 'me@studio', page: 47832, local: 40123, ports: [], always: false, url: 'http://localhost:40123/', state: 'off', problem: null };
let list: Tunnel[];
let changed: () => void;
const update = async (values: Partial<Tunnel>) => { list = list.map(one => ({ ...one, ...values })); await act(async () => changed()); };
beforeEach(() => {
  localStorage.clear();
  list = [];
  api.tunnels.mockReset().mockImplementation(async (action: string, id?: string, wish?: Partial<Tunnel>) => {
    if (action === 'save' && !id) list = [...list, { ...studio, ...wish }];
    else if (action === 'save') list = list.map(one => (one.id === id ? { ...one, ...wish } : one));
    else if (action === 'open') list = list.map(one => (one.id === id ? { ...one, state: 'connecting', problem: null } : one));
    else if (action === 'close') list = list.map(one => (one.id === id ? { ...one, state: 'off' } : one));
    else if (action === 'remove') list = list.filter(one => one.id !== id);
    return list;
  });
  api.onTunnelsChanged.mockReset().mockImplementation(async (handler: () => void) => { changed = handler; return () => {}; });
});

it('connects through SSH and opens the page when the connection is there', async () => {
  const user = userEvent.setup(), onOpenLink = vi.fn();
  render(<OtherComputers onOpenLink={onOpenLink} />);
  await user.type(screen.getByRole('textbox', { name: 'Pairing link or SSH name' }), 'me@studio{Enter}');
  expect(await screen.findByText('connecting…')).toBeInTheDocument();
  expect(api.tunnels.mock.calls.map(call => call[0])).toEqual(['list', 'save', 'open']);
  expect(onOpenLink).not.toHaveBeenCalled();
  await update({ state: 'on' });
  expect(await screen.findByText('connected')).toBeInTheDocument();
  await waitFor(() => expect(onOpenLink).toHaveBeenCalledExactlyOnceWith('http://localhost:40123/', 'studio'));
  await update({ state: 'waiting' });
  expect(screen.getByText('connection lost, trying again')).toBeInTheDocument();
  await update({ state: 'on' });
  expect(onOpenLink).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Disconnect' }));
  expect(screen.getByText('not connected')).toBeInTheDocument();
});

it('says what SSH needs and does not open a page then', async () => {
  const user = userEvent.setup(), onOpenLink = vi.fn();
  list = [studio];
  render(<OtherComputers onOpenLink={onOpenLink} />);
  await user.click(await screen.findByRole('button', { name: 'Open' }));
  await update({ state: 'off', problem: 'SSH needs you once. Run in a terminal: ssh me@studio' });
  expect(screen.getByRole('alert')).toHaveTextContent('ssh me@studio');
  expect(onOpenLink).not.toHaveBeenCalled();
});

it('opens a link that only works over there through the connection', async () => {
  const user = userEvent.setup(), onOpenLink = vi.fn();
  list = [studio];
  render(<OtherComputers onOpenLink={onOpenLink} />);
  await screen.findByText('not connected');
  const field = screen.getByRole('textbox', { name: 'Pairing link or SSH name' });
  await user.type(field, 'http://localhost:47832/#abc{Enter}');
  expect(screen.getByRole('alert')).toHaveTextContent('through SSH first');
  await update({ state: 'on' });
  await user.type(field, '{Enter}');
  expect(onOpenLink).toHaveBeenCalledExactlyOnceWith('http://localhost:40123/#abc', 'studio');
  expect(field).toHaveValue('');
});

it('brings the ports of programs there to this computer', async () => {
  const user = userEvent.setup(), onOpenLink = vi.fn();
  list = [{ ...studio, state: 'on' }];
  render(<OtherComputers onOpenLink={onOpenLink} />);
  await user.click(await screen.findByRole('button', { name: 'Actions for studio' }));
  await user.click(screen.getByRole('menuitem', { name: 'Ports…' }));
  const field = screen.getByRole('textbox', { name: 'Ports of studio' });
  await user.type(field, 'web{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Write numbers');
  await user.clear(field);
  await user.type(field, '3000 5173{Enter}');
  expect(api.tunnels).toHaveBeenLastCalledWith('save', 's', { ports: [3000, 5173] });
  await user.click(await screen.findByRole('button', { name: 'localhost:3000' }));
  expect(onOpenLink).toHaveBeenCalledWith('http://localhost:3000/', 'studio:3000');
  expect(readPorts(' ')).toEqual([]);
});
