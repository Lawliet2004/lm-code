import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SettingsNavigation } from './SettingsNavigation';
import { SETTINGS_REGISTRY } from '../settings/registry';

it('renders all grouped settings flat without accordions and filters by search', async () => {
  const user = userEvent.setup();
  const onPage = vi.fn();
  render(<SettingsNavigation page="general" onPage={onPage} />);

  // All destinations are immediately visible in the flat polished sidebar.
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(SETTINGS_REGISTRY.length);
  expect(screen.getByRole('button', { name: 'Settings: General' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('button', { name: 'Settings: Source control & Git' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Settings: Worktrees' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Settings: SnapShots' })).toBeVisible();

  const search = screen.getByRole('searchbox');
  await user.type(search, 'terminal bash');
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Settings: Bash' }));
  expect(onPage).toHaveBeenCalledWith('bash');

  await user.clear(search);
  expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(SETTINGS_REGISTRY.length);
});
