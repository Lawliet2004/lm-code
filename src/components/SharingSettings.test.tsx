import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SharingState } from '../lib/api';

const api = vi.hoisted(() => ({ sharing: vi.fn(), sharingInvite: vi.fn(), onSharingChanged: vi.fn(), tailscale: vi.fn(), testMessage: vi.fn(), guestSuggestions: vi.fn(), openExternal: vi.fn(), environmentInfo: vi.fn(), environmentTools: vi.fn(), saveEnvironment: vi.fn(), restartApp: vi.fn(async () => {}) }));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => '/opt/tools') }));
import { computers, readLink } from '../lib/computers';
import { qrCode } from '../lib/qr';
import { EnvironmentsSettings } from './EnvironmentsSettings';
import { GuestDialog } from './GuestDialog';
import { GuestSuggestions } from './GuestSuggestions';
import { SharingSettings } from './SharingSettings';

const session = { id: 'p', name: 'Safari on iPhone', scope: 'write' as const, createdAt: Date.now() - 1000, lastSeen: Date.now() };
let state: SharingState;
let changed: () => void;
beforeEach(() => {
  localStorage.clear();
  state = { on: true, network: true, port: 47832, listening: true, error: null, addresses: [{ url: 'http://192.168.1.20:47832', kind: 'network' }, { url: 'http://100.70.1.2:47832', kind: 'tailscale' }, { url: 'http://localhost:47832', kind: 'here' }], sessions: [] };
  for (const mock of Object.values(api)) mock.mockReset();
  api.restartApp.mockResolvedValue(undefined);
  api.sharing.mockImplementation(async () => state);
  api.sharingInvite.mockResolvedValue({ code: 'ab'.repeat(32), until: Date.now() + 600_000 });
  api.tailscale.mockResolvedValue({ installed: false });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  api.onSharingChanged.mockImplementation(async (handler: () => void) => { changed = handler; return () => {}; });
});

it('is off until it is turned on, and then says where it can be reached', async () => {
  const user = userEvent.setup();
  state = { ...state, on: false, listening: false, addresses: [] };
  render(<SharingSettings />);
  const toggle = await screen.findByRole('switch', { name: 'Let other devices in' });
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(screen.queryByRole('button', { name: 'Make a link' })).toBeNull();
  state = { ...state, on: true, error: 'Port 47832 is used by another program. Choose another one.' };
  await user.click(toggle);
  expect(api.sharing).toHaveBeenCalledWith('set', { on: true });
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose another one');
  expect(screen.getByRole('button', { name: 'Make a link' })).toBeDisabled();
});

it('makes a link for one device and forgets it when the page closes', async () => {
  const user = userEvent.setup();
  const view = render(<SharingSettings />);
  await user.click(await screen.findByRole('combobox', { name: 'It may' }));
  await user.click(screen.getByRole('option', { name: /^Read and write/ }));
  await user.click(screen.getByRole('button', { name: 'Make a link' }));
  expect(api.sharingInvite).toHaveBeenCalledWith('write');
  const link = await screen.findByRole('textbox', { name: 'Pairing link' });
  expect(link).toHaveValue(`http://192.168.1.20:47832/#${'ab'.repeat(32)}`);
  expect(screen.getByRole('img', { name: 'QR code of the pairing link' })).toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: 'Address of the link' }));
  await user.click(screen.getByRole('option', { name: /^100\.70/ }));
  expect(link).toHaveValue(`http://100.70.1.2:47832/#${'ab'.repeat(32)}`);
  view.unmount();
  expect(api.sharing).toHaveBeenCalledWith('withdraw');
});

it('shows a device as soon as it is paired, and signs it out', async () => {
  const user = userEvent.setup();
  render(<SharingSettings />);
  await user.click(await screen.findByRole('button', { name: 'Make a link' }));
  state = { ...state, sessions: [session] };
  await act(async () => changed());
  expect(await screen.findByText('Safari on iPhone is paired.')).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Pairing link' })).toBeNull();
  const devices = within(screen.getByRole('region', { name: 'Devices' }));
  await user.click(devices.getByRole('button', { name: 'Rename Safari on iPhone' }));
  await user.clear(devices.getByRole('textbox', { name: 'Name of Safari on iPhone' }));
  await user.keyboard('My phone{Enter}');
  expect(api.sharing).toHaveBeenCalledWith('rename', { id: 'p', name: 'My phone' });
  expect(devices.queryByRole('textbox')).toBeNull();
  // Escape leaves it alone.
  await user.click(devices.getByRole('button', { name: 'Rename Safari on iPhone' }));
  await user.keyboard('x{Escape}');
  expect(devices.queryByRole('textbox')).toBeNull();
  expect(api.sharing.mock.calls.filter(([action]) => action === 'rename')).toHaveLength(1);
  await user.click(devices.getByRole('combobox', { name: 'What Safari on iPhone may do' }));
  await user.click(screen.getByRole('option', { name: /^Read ?See/ }));
  expect(api.sharing).toHaveBeenCalledWith('scope', { id: 'p', scope: 'read' });
  await user.click(devices.getByRole('button', { name: 'Sign out' }));
  expect(api.sharing).not.toHaveBeenCalledWith('revoke', expect.anything());
  await user.click(devices.getByRole('button', { name: 'Sign it out?' }));
  expect(api.sharing).toHaveBeenCalledWith('revoke', { id: 'p' });
});

it('draws codes that cameras know: three corners, a rhythm between them, and no text that is too long', () => {
  const code = qrCode('http://192.168.1.20:47832/#' + 'ab'.repeat(32));
  expect(code).toHaveLength(41);
  const corner = (x: number, y: number) => code.slice(y, y + 7).map(row => row.slice(x, x + 7).map(on => (on ? '#' : '.')).join('')).join();
  const wanted = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'].join();
  expect([corner(0, 0), corner(34, 0), corner(0, 34)]).toEqual([wanted, wanted, wanted]);
  expect(code[6].slice(8, 33).every((on, at) => on === (at % 2 === 0))).toBe(true);
  expect(() => qrCode('x'.repeat(700))).toThrow('too long');
});

const info = { name: 'studio', system: 'Ubuntu 26.04 · x86_64', shell: '/bin/zsh', processors: 16, memory: 32 * 1024 ** 3, data: '/d', shellPath: true, extra: [], restart: false, hasShell: true, folders: [{ path: '/opt/homebrew/bin', from: 'shell' as const, exists: true }, { path: '/gone', from: 'system' as const, exists: false }] };
it('shows programs with their versions and what is missing', async () => {
  const user = userEvent.setup();
  const onOpenLink = vi.fn();
  api.environmentInfo.mockResolvedValue(info);
  api.environmentTools.mockResolvedValue([{ id: 'git', path: '/usr/bin/git', version: '2.51.0', problem: null }, { id: 'node', path: '/usr/bin/node', version: null, problem: 'libuv is missing' }, { id: 'docker', path: null, version: null, problem: null }, { id: 'go', path: null, version: null, problem: null }]);
  api.saveEnvironment.mockResolvedValue({ ...info, extra: ['/opt/tools'], restart: true });
  render(<EnvironmentsSettings onOpenLink={onOpenLink} />);
  expect(await screen.findByText('2.51.0')).toBeInTheDocument();
  expect(screen.getByText('Does not start')).toBeInTheDocument();
  expect(screen.getByText('libuv is missing')).toBeInTheDocument();
  // Languages nobody needs here are only listed when they are there.
  expect(screen.queryByText('Go')).toBeNull();
  await user.click(screen.getByRole('button', { name: /^Get it/ }));
  expect(onOpenLink).toHaveBeenCalledWith('https://docs.docker.com/get-started/get-docker/', 'Docker');
  await user.click(screen.getByRole('button', { name: 'Show all 2 folders' }));
  expect(screen.getByText('from your shell')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add folder' }));
  expect(api.saveEnvironment).toHaveBeenCalledWith(true, ['/opt/tools']);
  await user.click(await screen.findByRole('button', { name: 'Restart LM Code' }));
  expect(api.restartApp).toHaveBeenCalled();
});

it('keeps other computers without their code', async () => {
  const user = userEvent.setup();
  const onOpenLink = vi.fn();
  api.environmentInfo.mockResolvedValue(info);
  api.environmentTools.mockResolvedValue([]);
  render(<EnvironmentsSettings onOpenLink={onOpenLink} />);
  const field = screen.getByRole('textbox', { name: 'Pairing link or SSH name' });
  await user.type(field, 'http://');
  await user.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Paste the whole link');
  await user.clear(field);
  await user.type(field, `http://192.168.1.9:47832/#${'cd'.repeat(32)}`);
  await user.click(screen.getByRole('button', { name: 'Add' }));
  expect(onOpenLink).toHaveBeenCalledWith(`http://192.168.1.9:47832/#${'cd'.repeat(32)}`, '192.168.1.9');
  expect(computers()).toMatchObject([{ name: '192.168.1.9', url: 'http://192.168.1.9:47832/' }]);
  expect(localStorage.getItem('lmcode.computers.v1')).not.toContain('cdcd');
  expect(() => readLink('file:///etc/passwd')).toThrow();
});

it('turns HTTPS on through Tailscale and prefers that address for a link', async () => {
  const user = userEvent.setup();
  api.tailscale.mockResolvedValue({ installed: true, running: true, address: null });
  render(<SharingSettings />);
  const toggle = await screen.findByRole('switch', { name: 'HTTPS through Tailscale' });
  api.tailscale.mockResolvedValue({ installed: true, running: true, address: 'https://box.tail1.ts.net' });
  state = { ...state, addresses: [{ url: 'https://box.tail1.ts.net', kind: 'https' }, ...state.addresses] };
  await user.click(toggle);
  expect(api.tailscale).toHaveBeenLastCalledWith('tailscaleOn');
  await waitFor(() => expect(toggle).toBeChecked());
  await user.click(screen.getByRole('button', { name: 'Make a link' }));
  expect(await screen.findByRole('textbox', { name: 'Pairing link' })).toHaveValue(`https://box.tail1.ts.net/#${'ab'.repeat(32)}`);
});

it('sends messages to an address and says whether a test arrived', async () => {
  const user = userEvent.setup();
  state = { ...state, on: false, push: { address: '', always: false, devices: [], problem: null } };
  api.sharing.mockImplementation(async (action: string, input?: { address?: string }) => { if (action === 'push' && input?.address !== undefined) state = { ...state, push: { ...state.push!, address: input.address } }; return state; });
  render(<SharingSettings />);
  await user.click(await screen.findByRole('button', { name: 'Make a topic' }));
  // Its name cannot be guessed.
  expect(state.push!.address).toMatch(/^https:\/\/ntfy\.sh\/lmcode-[0-9a-f]{24}$/);
  expect(await screen.findByRole('img', { name: 'QR code of the topic' })).toBeInTheDocument();
  api.testMessage.mockRejectedValueOnce(new Error('The address answered with 403 Forbidden.'));
  await user.click(screen.getByRole('button', { name: 'Send a test' }));
  expect(await screen.findByText(/403 Forbidden/)).toBeInTheDocument();
});

it('gives a guest a link to one thread and ends the visit', async () => {
  const user = userEvent.setup();
  render(<GuestDialog thread="t1" title="Fix the cart" onClose={vi.fn()} />);
  await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Sam');
  await user.click(screen.getByRole('radio', { name: 'Read and suggest' }));
  await user.click(screen.getByRole('radio', { name: 'An hour' }));
  await user.click(screen.getByRole('button', { name: 'Make a link' }));
  expect(api.sharingInvite).toHaveBeenCalledWith('suggest', { thread: 't1', hours: 1, name: 'Sam' });
  expect(await screen.findByRole('textbox', { name: 'Pairing link' })).toBeInTheDocument();
  state = { ...state, sessions: [session, { ...session, id: 'g', name: 'Sam', scope: 'suggest', only: 't1', until: Date.now() + 3_600_000 }] };
  act(() => changed());
  const guests = await screen.findByRole('list', { name: 'Guests of this thread' });
  expect(screen.queryByRole('textbox', { name: 'Pairing link' })).toBeNull();
  expect(within(guests).getAllByRole('listitem')).toHaveLength(1);
  await user.click(within(guests).getByRole('button', { name: 'End' }));
  await user.click(within(guests).getByRole('button', { name: /End the visit/ }));
  expect(api.sharing).toHaveBeenCalledWith('revoke', { id: 'g' });
});

it('keeps a suggestion apart until the person takes it over', async () => {
  const user = userEvent.setup(), onUse = vi.fn();
  api.guestSuggestions.mockResolvedValue([{ id: 's', thread: 't1', from: 'Sam', text: 'Try dark mode', at: 1 }, { id: 'x', thread: 'other', from: 'Kim', text: 'Not here', at: 1 }]);
  render(<GuestSuggestions thread="t1" onUse={onUse} />);
  expect(await screen.findByText('Sam suggests')).toBeInTheDocument();
  expect(screen.queryByText('Not here')).toBeNull();
  expect(onUse).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Put in message box' }));
  expect(onUse).toHaveBeenCalledWith('Try dark mode');
  expect(api.sharing).toHaveBeenCalledWith('dropSuggestion', { id: 's' });
});

it('lets a new device in only after a yes', async () => {
  const user = userEvent.setup();
  state = { ...state, confirm: true, sessions: [{ ...session, waiting: true }] };
  render(<SharingSettings />);
  expect(await screen.findByRole('switch', { name: 'Ask before a new device gets in' })).toBeChecked();
  expect(screen.queryByRole('heading', { name: 'Devices' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Allow' }));
  expect(api.sharing).toHaveBeenCalledWith('allow', { id: 'p' });
});

it('connects an app with a key that is shown once', async () => {
  const { connections } = await import('./SharingApps');
  expect(connections('http://localhost:1', 'k')[0].text).toBe('claude mcp add --transport http lm-code http://localhost:1/mcp --header "Authorization: Bearer k"');
  expect(JSON.parse(connections('http://localhost:1', 'k')[1].text).mcpServers['lm-code'].headers.Authorization).toBe('Bearer k');
});
