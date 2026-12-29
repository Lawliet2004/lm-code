import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MaintenanceSettings } from './WorkspaceFeatureSettings';
import { lightweightStartup, saveLightweightStartup } from '../lib/startup';

it('persists lightweight startup across launches independently of editor restoration', () => {
  const view = <MaintenanceSettings onResetAppearance={vi.fn()} onNavigate={vi.fn()} onRefreshBootstrap={vi.fn()} />;
  const toggle = () => screen.getByRole('switch', { name: 'Lightweight startup' });
  try {
    const first = render(view);
    expect(toggle()).not.toBeChecked();
    fireEvent.click(toggle());
    expect(lightweightStartup()).toBe(true);
    first.unmount();
    render(view);
    expect(toggle()).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Restore open editors at startup' })).not.toBeChecked();
    fireEvent.click(toggle());
    expect(lightweightStartup()).toBe(false);
  } finally { saveLightweightStartup(false); }
});
