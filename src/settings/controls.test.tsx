import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: String,
  api: { getPresentationDefault: async () => 'auto', setPresentationDefault: async () => 'auto' },
}));

import { AppearanceSettings } from '../components/AppearanceSettings';
import { ChatSettings } from '../components/ChatSettings';
import { SettingsModal } from '../components/SettingsModal';
import type { Page } from '../components/Sidebar';
import { defaultAppearance } from '../lib/appearance';
import { matchControls, SETTINGS_CONTROLS } from './controls';
import { getSettingsNavItem } from './registry';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
});

function Settings() {
  const [page, setPage] = useState<Page>('general');
  return <SettingsModal page={page} onPage={setPage} onClose={() => {}}>
    {page === 'appearance' ? <AppearanceSettings preferences={defaultAppearance} theme="dark" onChange={() => {}} onReset={() => {}} saveError="" />
      : page === 'inference' ? <ChatSettings preferences={{ runtimePath: '', modelPath: '', systemPrompt: '', temperature: 0.7, topP: 1, maxTokens: 2048 }} busy={false} nativeAvailable onSave={async () => {}} />
      : <p>{page}</p>}
  </SettingsModal>;
}

it('goes from a search straight to the control and marks it', async () => {
  const user = userEvent.setup();
  render(<Settings />);
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'font size');
  expect(screen.getByRole('button', { name: 'Code size, in Appearance' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Text size, in Appearance' }));
  const slider = screen.getByRole('slider', { name: 'Text size' });
  expect(slider).toHaveFocus();
  expect(slider.closest('.preference-row')).toHaveAttribute('data-setting-found');
  await waitFor(() => expect(document.querySelector('[data-setting-found]')).toBeNull(), { timeout: 3000 });
});

it('opens another page at the control', async () => {
  const user = userEvent.setup();
  render(<Settings />);
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'temperature{Enter}');
  const field = await screen.findByRole('spinbutton', { name: 'Temperature' });
  await waitFor(() => expect(field).toHaveFocus());
  expect(field.closest('.preference-row')).toHaveAttribute('data-setting-found');
});

it('opens a tab and a fold to reach a control', async () => {
  const user = userEvent.setup();
  render(<Settings />);
  const search = screen.getByRole('searchbox', { name: 'Search settings' });
  await user.type(search, 'chat width{Enter}');
  await waitFor(() => expect(screen.getByRole('group', { name: 'Chat width' }).closest('.preference-row')).toHaveAttribute('data-setting-found'));
  // From another tab, the color sits two steps deep.
  await user.clear(search);
  await user.type(search, 'workspace tint{Enter}');
  await waitFor(() => expect(screen.getByRole('group', { name: 'Workspace tint' }).closest('.preference-row')).toHaveAttribute('data-setting-found'));
  expect(screen.getByRole('tab', { name: 'Theme' })).toHaveAttribute('aria-selected', 'true');
});

it('ranks names above keywords and lets a page name win', async () => {
  expect(matchControls('model')[0].label).toBe('Default agent and model');
  expect(matchControls('font size').map(item => item.label)).toEqual(['Code size', 'Text size']);
  expect(matchControls('  ')).toEqual([]);
  const user = userEvent.setup();
  render(<Settings />);
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'storage{Enter}');
  expect(screen.getByText('storage')).toBeInTheDocument();
});

it('only lists controls that a settings page really has', () => {
  const sources = ['src/components', 'src/settings', 'src/settings/providers'].flatMap(folder => readdirSync(folder)
    .filter(name => name.endsWith('.tsx') && !name.includes('.test.'))
    .map(name => readFileSync(join(folder, name), 'utf8'))).join('\n').replace(/&amp;/g, '&');
  const missing = SETTINGS_CONTROLS.filter(control => {
    const text = (control.text ?? control.label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !getSettingsNavItem(control.page) || !new RegExp(`>\\s*${text}\\s*[<{]|title="${text}"`).test(sources);
  });
  expect(missing.map(control => control.label)).toEqual([]);
});
