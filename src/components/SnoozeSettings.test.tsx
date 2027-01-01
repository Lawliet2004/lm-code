import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const ask = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: ask }));
import { updateAppSettings } from '../lib/appSettings';
import { saveSnoozes, snoozes } from '../lib/snooze';
import { mayMove } from '../lib/threadQuestions';
import { choose } from '../test/choose';
import { SnoozeOptions } from './SnoozeOptions';
import { SnoozeSettings } from './SnoozeSettings';

beforeEach(() => { localStorage.clear(); saveSnoozes(null); ask.mockReset(); updateAppSettings({ clock: '24', askArchive: false, askUnpin: false }); });

it('edits what the snooze menu offers', async () => {
  const user = userEvent.setup(), onPick = vi.fn();
  render(<><SnoozeSettings /><div role="menu"><SnoozeOptions onPick={onPick} onBack={() => {}} /></div></>);
  await user.click(screen.getByRole('button', { name: 'Remove In a week at 09:00' }));
  await choose('Kind of Tomorrow at 09:00', /On a weekday/);
  await choose('Weekday of Monday at 09:00', 'Friday');
  const time = screen.getByRole('textbox', { name: 'Time of Friday at 09:00' });
  await user.clear(time);
  await user.type(time, '16:30{Enter}');
  await user.click(screen.getByRole('button', { name: 'Add choice' }));
  await choose('Unit of In 2 hours', 'days');
  expect(snoozes()).toEqual([{ kind: 'after', minutes: 60 }, { kind: 'weekday', weekday: 5, time: '16:30' }, { kind: 'after', minutes: 2880 }]);
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Back', 'In one hour', 'Friday at 16:30', 'In 2 days', 'Indefinitely']);
  await user.click(screen.getByRole('menuitem', { name: 'In one hour' }));
  expect(onPick.mock.calls[0][0]).toBeGreaterThan(Date.now() + 3_500_000);
  await user.click(screen.getByRole('button', { name: 'Use the defaults' }));
  expect(screen.getByRole('menuitem', { name: 'In a week at 09:00' })).toBeInTheDocument();
});

it('asks before a thread is archived, unpinned or trashed only when told to', async () => {
  expect(await mayMove('archive', 'Cart')).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  updateAppSettings({ askArchive: true, askUnpin: true, askTrash: true });
  ask.mockResolvedValue(false);
  expect(await mayMove('archive', 'Cart')).toBe(false);
  expect(ask.mock.calls[0][0]).toContain('Archive “Cart”?');
  expect(await mayMove('unpin', 'Cart')).toBe(false);
  expect(await mayMove('trash', 'Cart', 3)).toBe(false);
  expect(ask.mock.calls[2][0]).toContain('Move 3 threads to Trash?');
  // Bringing a thread back or pinning it asks nothing.
  expect(await mayMove('restore', 'Cart')).toBe(true);
  expect(await mayMove('pin', 'Cart')).toBe(true);
  expect(ask).toHaveBeenCalledTimes(3);
});
