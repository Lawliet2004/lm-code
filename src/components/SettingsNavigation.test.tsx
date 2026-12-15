import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SettingsNavigation } from './SettingsNavigation';
import { SETTINGS_REGISTRY } from '../settings/registry';

it('keeps everyday settings visible and makes every destination reachable through search', async () => {
  const user = userEvent.setup();
  const onPage = vi.fn();
  render(<SettingsNavigation page="general" onPage={onPage} />);
  expect(screen.getByRole('button', { name: 'Settings: Knowledge Work' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Settings: Bash' })).toBeNull();
  const search = screen.getByRole('searchbox');
  await user.type(search, 'terminal bash');
  await user.click(screen.getByRole('button', { name: 'Settings: Bash' }));
  expect(onPage).toHaveBeenCalledWith('bash');
  await user.clear(search);
  for (const group of screen.getAllByRole('button', { expanded: false })) await user.click(group);
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(SETTINGS_REGISTRY.length);
});
