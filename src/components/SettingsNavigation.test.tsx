import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SettingsNavigation } from './SettingsNavigation';
import { getSettingsNavItem, getSettingsTabs, SETTINGS_REGISTRY } from '../settings/registry';

it('renders all grouped settings flat without accordions and filters by search', async () => {
  const user = userEvent.setup();
  const onPage = vi.fn();
  render(<SettingsNavigation page="general" onPage={onPage} />);

  // Browsing lists one entry per topic; related pages are tabs of it.
  const entries = SETTINGS_REGISTRY.filter(item => !item.parent).length;
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(entries);
  expect(screen.getByRole('button', { name: 'Settings: General' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('button', { name: 'Settings: Source control & Git' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Settings: Storage' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Settings: Archive' })).toBeVisible();

  const search = screen.getByRole('searchbox');
  await user.type(search, 'venv interpreters');
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Settings: Code execution' }));
  expect(onPage).toHaveBeenCalledWith('execution');

  await user.clear(search);
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(entries);
});

it('keeps every grouped page reachable as a tab of a real entry', () => {
  for (const item of SETTINGS_REGISTRY.filter(entry => entry.parent)) {
    expect(getSettingsNavItem(item.parent!)?.parent).toBeUndefined();
    expect(getSettingsTabs(item.page).map(tab => tab.page)).toContain(item.page);
  }
  expect(getSettingsTabs('hooks').map(tab => tab.page)).toEqual(['tools', 'hooks', 'permission-rules']);
  expect(getSettingsTabs('general')).toEqual([]);
  render(<SettingsNavigation page="hooks" onPage={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Settings: Tools & permissions' })).toHaveAttribute('aria-current', 'page');
});

it('searches from the keyboard: Enter opens the first match, arrows move, Escape clears before closing', async () => {
  const user = userEvent.setup();
  const onPage = vi.fn();
  const close = vi.fn();
  render(<div onKeyDown={event => { if (event.key === 'Escape') close(); }}><SettingsNavigation page="general" onPage={onPage} /></div>);
  const search = screen.getByRole('searchbox');
  await user.type(search, 'git');
  const matches = screen.getAllByRole('button', { name: /^Settings: / });
  expect(matches.length).toBeGreaterThan(1);
  await user.keyboard('{Enter}');
  expect(onPage).toHaveBeenLastCalledWith(matches[0].dataset.page);
  await user.keyboard('{ArrowDown}');
  expect(matches[0]).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(matches[1]).toHaveFocus();
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(search).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(search).toHaveValue('');
  expect(close).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(close).toHaveBeenCalledOnce();
});
