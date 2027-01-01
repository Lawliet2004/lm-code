import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ConnectorView } from '../lib/types';

const mocks = vi.hoisted(() => ({
  saveRemoteConnector: vi.fn(), removeRemoteConnector: vi.fn(), saveLocalConnector: vi.fn(), removeLocalConnector: vi.fn(), resolveConnectorCommand: vi.fn(),
  connectConnector: vi.fn(), signInConnector: vi.fn(), disconnectConnector: vi.fn(), cancelConnectorSignIn: vi.fn(),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, api: mocks, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { McpServers } from './McpServers';

const view = (id: string, more: Partial<ConnectorView> = {}): ConnectorView => ({ id, name: 'Studio', description: 'Studio', url: '', authType: id.startsWith('local') ? 'local' : 'none', connected: true, hasCredential: false, tools: [{ name: 'a', description: '', inputSchema: {} }] as never, ...more });
const onUse = vi.fn();
function Page({ initial = [] as ConnectorView[] }) {
  const [connectors, setConnectors] = useState(initial);
  return <McpServers connectors={connectors} directory="/p" selected={[]} busy={false} onUse={onUse} onChange={setConnectors} onAll={vi.fn()} />;
}
const paste = async (text: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Add a server/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Server address, command or config' }), { target: { value: text } });
  return user;
};
beforeEach(() => {
  onUse.mockReset();
  Object.values(mocks).forEach(mock => mock.mockReset().mockResolvedValue(undefined));
  mocks.resolveConnectorCommand.mockResolvedValue({ executable: '/usr/bin/npx', home: '/home/me' });
  mocks.connectConnector.mockImplementation(async (id: string) => view(id));
  mocks.signInConnector.mockImplementation(async (id: string) => view(id, { authType: 'oauth' }));
});

it('adds an open web server from its address and lets threads use it', async () => {
  render(<Page />);
  const user = await paste('https://mcp.studio.example/mcp');
  await user.click(screen.getByRole('button', { name: 'Add and connect' }));
  expect(await screen.findByText('Connected with 1 tool')).toBeInTheDocument();
  expect(mocks.saveRemoteConnector).toHaveBeenCalledTimes(1);
  expect(mocks.saveRemoteConnector.mock.calls[0][0]).toMatchObject({ url: 'https://mcp.studio.example/mcp', auth: { type: 'none' } });
  expect(mocks.signInConnector).not.toHaveBeenCalled();
  expect(onUse).toHaveBeenCalledWith(expect.stringMatching(/^custom-/), true);
  expect(within(screen.getByRole('list', { name: 'Your servers' })).getByText('Studio')).toBeInTheDocument();
});

it('asks for a sign-in only when the server wants one, and leaves nothing behind when it fails', async () => {
  mocks.connectConnector.mockRejectedValueOnce(new Error('Could not connect: Auth required'));
  mocks.signInConnector.mockRejectedValueOnce(new Error('Sign-in cancelled.'));
  render(<Page />);
  const user = await paste('https://mcp.studio.example/mcp');
  await user.click(screen.getByRole('button', { name: 'Add and connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in cancelled.');
  const id = mocks.saveRemoteConnector.mock.calls[0][0].id;
  expect(mocks.removeRemoteConnector).toHaveBeenCalledWith(id);
  expect(onUse).not.toHaveBeenCalled();
  // The form is still filled in, so trying again is one click.
  mocks.connectConnector.mockRejectedValueOnce(new Error('Could not connect: Auth required'));
  await user.click(screen.getByRole('button', { name: 'Add and connect' }));
  expect(await screen.findByText('Connected with 1 tool')).toBeInTheDocument();
});

it('shows the first answer when a server has no sign-in at all', async () => {
  mocks.connectConnector.mockRejectedValueOnce(new Error('Could not connect: 503'));
  mocks.signInConnector.mockRejectedValueOnce(new Error("The provider's authorization settings could not be discovered."));
  render(<Page />);
  const user = await paste('https://down.example/mcp');
  await user.click(screen.getByRole('button', { name: 'Add and connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('503');
});

it('waits for missing keys and paths, then starts the program it named', async () => {
  render(<Page />);
  const user = await paste('{"mcpServers":{"studio":{"command":"npx","args":["-y","studio-mcp","/path/to/folder"],"env":{"STUDIO_KEY":"YOUR_API_KEY"}}}}');
  const add = screen.getByRole('button', { name: 'Add and connect' });
  expect(add).toBeDisabled();
  expect(screen.getByText(/with your access to files/)).toHaveTextContent('npx -y studio-mcp /path/to/folder');
  await user.type(screen.getByLabelText('Argument 3'), '/home/me/films');
  expect(add).toBeDisabled();
  expect(screen.getByLabelText('STUDIO_KEY')).toHaveAttribute('type', 'password');
  await user.type(screen.getByLabelText('STUDIO_KEY'), 'k-1');
  await user.click(add);
  await waitFor(() => expect(mocks.connectConnector).toHaveBeenCalled());
  expect(mocks.saveLocalConnector).toHaveBeenCalledWith(expect.objectContaining({
    name: 'studio', executable: '/usr/bin/npx', arguments: ['-y', 'studio-mcp', '/home/me/films'], environment: { STUDIO_KEY: 'k-1' }, workingDirectory: '/p' }));
});

it('explains a program that is not installed', async () => {
  mocks.resolveConnectorCommand.mockResolvedValue({ executable: null, home: '/home/me' });
  render(<Page />);
  const user = await paste('uvx mcp-for-blender');
  await user.click(screen.getByRole('button', { name: 'Add and connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Install uv from astral.sh/uv');
  expect(mocks.saveLocalConnector).not.toHaveBeenCalled();
});

it('adds several servers and reports each one', async () => {
  mocks.connectConnector.mockImplementation(async (id: string) => { if (id.startsWith('local')) throw new Error('Local connector handshake failed.'); return view(id); });
  render(<Page />);
  const user = await paste('{"mcpServers":{"a":{"command":"npx","args":["-y","a-mcp"]},"b":{"url":"https://b.example/mcp"}}}');
  await user.click(screen.getByRole('button', { name: 'Add 2 servers' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('handshake failed');
  expect(screen.getByText('Connected with 1 tool')).toBeInTheDocument();
  expect(mocks.removeLocalConnector).toHaveBeenCalled();
  // Only the failed one is left to try.
  expect(screen.getByRole('button', { name: 'Add and connect' })).toBeEnabled();
});

it('disconnects before it removes a server, after a second click', async () => {
  const user = userEvent.setup();
  render(<Page initial={[view('custom-1'), view('github', { name: undefined, connected: false }), view('canva', { name: undefined })]} />);
  // Services that are neither added nor connected stay in the full list.
  expect(screen.queryByText('Github')).toBeNull();
  expect(screen.getByText('Canva')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Remove Canva' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Remove Studio' }));
  expect(mocks.removeRemoteConnector).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Remove Studio' }));
  await waitFor(() => expect(mocks.removeRemoteConnector).toHaveBeenCalledWith('custom-1'));
  expect(mocks.disconnectConnector).toHaveBeenCalledWith('custom-1', false);
  expect(screen.queryByText('Studio')).toBeNull();
});
