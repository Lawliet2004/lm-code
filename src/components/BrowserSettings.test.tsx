import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  browserProfiles: vi.fn(), browserClearShared: vi.fn(async () => {}), getAutomationConfig: vi.fn(), saveAutomationConfig: vi.fn(async () => {}), automationDiagnostics: vi.fn(), installBrowserEngine: vi.fn(), resetAutomation: vi.fn(async () => {}),
}));
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
import { browserSettings, fitDevice, searchAddress, updateBrowserSettings } from '../lib/browserSettings';
import { openedOutside } from '../lib/openLink';
import { BrowserSettings } from './BrowserSettings';

const config = { browserEnabled: false, computerEnabled: false, browserPackagePath: '', browserExecutablePath: '', browserChannel: 'chrome', headless: false };
beforeEach(() => {
  localStorage.clear();
  updateBrowserSettings({});
  for (const mock of Object.values(api)) mock.mockClear();
  api.browserProfiles.mockReset().mockResolvedValue([{ id: 'work', name: 'Work' }]);
  api.getAutomationConfig.mockResolvedValue(config);
  api.automationDiagnostics.mockResolvedValue({ browser: { available: false, message: 'Set up the engine first.' } });
});

it('searches where the user wants to', () => {
  expect(searchAddress('a b&c')).toBe('https://duckduckgo.com/?q=a%20b%26c');
  updateBrowserSettings({ search: 'kagi' });
  expect(searchAddress('x')).toBe('https://kagi.com/search?q=x');
  updateBrowserSettings({ search: 'custom', searchUrl: 'javascript:%s' });
  expect(searchAddress('x')).toBe('https://duckduckgo.com/?q=x');
  updateBrowserSettings({ searchUrl: 'http://localhost:8888/search?q=%s' });
  expect(searchAddress('x')).toBe('http://localhost:8888/search?q=x');
});

it('fits a device into its room and never enlarges it', () => {
  expect(fitDevice({ width: 1440, height: 900 }, { width: 720, height: 900 })).toBe(0.5);
  expect(fitDevice({ width: 390, height: 844 }, { width: 1200, height: 422 })).toBe(0.5);
  expect(fitDevice({ width: 390, height: 844 }, { width: 2000, height: 2000 })).toBe(1);
  expect(fitDevice({ width: 0, height: 0 }, { width: 720, height: 900 })).toBe(1);
});

it('sends links outside only when asked, and only web links', async () => {
  const user = userEvent.setup();
  expect(openedOutside('https://example.com', vi.fn())).toBe(false);
  render(<BrowserSettings />);
  await user.click(screen.getByRole('radio', { name: 'System browser' }));
  expect(openedOutside('https://example.com', vi.fn())).toBe(true);
  expect(openedOutside('file:///home/a.html', vi.fn())).toBe(false);
  expect(openUrl.mock.calls).toEqual([['https://example.com']]);
});

it('keeps choices for new pages and refuses a search address without a place for the words', async () => {
  const user = userEvent.setup();
  render(<BrowserSettings />);
  await user.click(screen.getByRole('combobox', { name: 'Size' }));
  await user.click(screen.getByRole('option', { name: /^iPad Air/ }));
  await user.click(screen.getByRole('radio', { name: 'Dark' }));
  await user.click(screen.getByRole('combobox', { name: 'Search engine' }));
  await user.click(screen.getByRole('option', { name: 'Another one' }));
  const address = screen.getByRole('textbox', { name: 'Search address' });
  await user.clear(address);
  await user.type(address, 'https://example.com/{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Write a web address with %s in it.');
  expect(browserSettings()).toMatchObject({ device: 'ipad', scheme: 'dark', search: 'custom', searchUrl: 'https://duckduckgo.com/?q=%s' });
});

it('adds, clears and deletes profiles, and falls back when the usual one is gone', async () => {
  const user = userEvent.setup();
  updateBrowserSettings({ profile: 'work' });
  render(<BrowserSettings />);
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Profile' })).toHaveTextContent('Work'));
  await user.click(screen.getByRole('button', { name: 'Add profile' }));
  expect(api.browserProfiles).toHaveBeenLastCalledWith('add', undefined, 'Profile 2');
  const section = screen.getByRole('region', { name: 'Profiles' });
  await user.click(within(section).getByRole('button', { name: 'Clear' }));
  expect(api.browserProfiles).not.toHaveBeenCalledWith('clear', 'work', undefined);
  await user.click(within(section).getByRole('button', { name: 'Clear all its data?' }));
  expect(await screen.findByText('Work is empty again.')).toBeInTheDocument();
  await user.click(within(section).getByRole('button', { name: 'Clear cookies' }));
  await user.click(within(section).getByRole('button', { name: 'Sign out everywhere?' }));
  expect(api.browserClearShared).toHaveBeenCalledWith(true, false);
  api.browserProfiles.mockResolvedValue([]);
  await user.click(within(section).getByRole('button', { name: 'Delete Work' }));
  await user.click(within(section).getByRole('button', { name: 'Delete it?' }));
  await waitFor(() => expect(browserSettings().profile).toBe(''));
});

it('offers the agent browser once its engine is there', async () => {
  const user = userEvent.setup();
  render(<BrowserSettings />);
  const toggle = screen.getByRole('switch', { name: 'Let models use a browser' });
  expect(await screen.findByText('Set up the engine first.')).toBeInTheDocument();
  expect(toggle).toBeDisabled();
  api.installBrowserEngine.mockResolvedValue({ ...config, browserPackagePath: '/engine' });
  api.automationDiagnostics.mockResolvedValue({ browser: { available: true, message: 'Found.' } });
  await user.click(screen.getByRole('button', { name: 'Install' }));
  expect(await screen.findByText('Installed')).toBeInTheDocument();
  await user.click(toggle);
  expect(api.saveAutomationConfig).toHaveBeenLastCalledWith({ ...config, browserPackagePath: '/engine', browserEnabled: true });
  api.saveAutomationConfig.mockRejectedValueOnce(new Error('Stop the current response before changing automation settings.'));
  await user.click(screen.getByRole('switch', { name: 'Work in the background' }));
  expect(await screen.findByText(/Stop the current response/)).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'Work in the background' })).not.toBeChecked();
});
