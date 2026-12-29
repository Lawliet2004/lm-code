import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import pluginCatalog from '../lib/pluginCatalog.json';
import catalog from '../lib/catalog.json';

const mocks = vi.hoisted(() => ({
  listPluginBundles: vi.fn(), installPluginBundle: vi.fn(), removePluginBundle: vi.fn(), listSkills: vi.fn(), listConnectors: vi.fn(),
  connectConnector: vi.fn(), signInConnector: vi.fn(), setSkillActive: vi.fn(), installSkill: vi.fn(), readSkillFile: vi.fn(), listPlugins: vi.fn(), cancelConnectorSignIn: vi.fn(),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, api: mocks, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { PluginsPage } from './PluginsPage';

let installed: Set<string>;
const connector = (id: string) => ({ id, connected: true, hasCredential: false, tools: [{ name: 'look_up', description: 'Look it up' }] });
beforeEach(() => {
  installed = new Set();
  Object.values(mocks).forEach(mock => mock.mockReset().mockResolvedValue(undefined));
  mocks.listPluginBundles.mockImplementation(async () => pluginCatalog.plugins.map(plugin => ({ ...plugin, installed: installed.has(plugin.id) })));
  mocks.installPluginBundle.mockImplementation(async (id: string) => { installed.add(id); });
  mocks.removePluginBundle.mockImplementation(async (id: string) => { installed.delete(id); });
  mocks.listSkills.mockResolvedValue([]);
  mocks.listPlugins.mockResolvedValue([]);
  mocks.listConnectors.mockResolvedValue([]);
  mocks.connectConnector.mockImplementation(async (id: string) => connector(id));
  mocks.signInConnector.mockImplementation(async (id: string) => connector(id));
});
const setup = () => {
  const props = { selectedConnectors: ['mine'], onSelectConnectors: vi.fn(), busy: false, onNavigate: vi.fn(), onStartInChat: vi.fn() };
  render(<PluginsPage {...props} />);
  return { props, user: userEvent.setup() };
};

it('only bundles connectors and skills that the catalog knows', () => {
  for (const plugin of pluginCatalog.plugins) {
    for (const id of plugin.connectors) expect(catalog.connectors.map(item => item.name)).toContain(id);
    for (const id of plugin.skills) expect(catalog.skills.map(item => item.name)).toContain(id);
  }
});

it('adds a plugin with the plus button, connects its public server, and lets the chat use it', async () => {
  const { props, user } = setup();
  await user.click(await screen.findByRole('button', { name: 'Add DeepWiki' }));
  expect(await screen.findByText('DeepWiki is ready.')).toBeVisible();
  expect(mocks.installPluginBundle).toHaveBeenCalledWith('deepwiki');
  expect(mocks.connectConnector).toHaveBeenCalledWith('deepwiki', undefined);
  expect(props.onSelectConnectors).toHaveBeenCalledWith(['mine', 'deepwiki']);
  await user.click(screen.getByRole('tab', { name: /^Added/ }));
  expect(screen.getAllByRole('button', { name: /^About / })).toHaveLength(1);
});

it('shows what a plugin holds, and asks for an account when it needs one', async () => {
  const { user } = setup();
  await user.click(await screen.findByRole('button', { name: 'Add GitHub' }));
  expect(await screen.findByText(/Connect your account below/)).toBeVisible();
  expect(mocks.connectConnector).not.toHaveBeenCalled();
  const github = pluginCatalog.plugins.find(plugin => plugin.id === 'github')!;
  await user.click(screen.getByRole('tab', { name: /^Rules/ }));
  expect(screen.getByRole('heading', { name: github.rules[0].name })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(mocks.removePluginBundle).toHaveBeenCalledWith('github'));
  expect(await screen.findByText(/accounts stay connected/)).toBeVisible();
});

it('reports a failed install and leaves the plugin not added', async () => {
  mocks.installPluginBundle.mockRejectedValue(new Error('Offline mode is on.'));
  const { user } = setup();
  await user.click(await screen.findByRole('button', { name: 'Add DeepWiki' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Offline mode is on.');
  expect(within(document.body).getByRole('button', { name: 'Add DeepWiki' })).toBeEnabled();
});
