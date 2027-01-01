import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ readAloud: vi.fn() }));
vi.mock('./api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => String(e) }));
import { ReadAloud } from '../components/ReadAloud';
import { spoken } from './readAloud';

it('leaves out what nobody wants to hear', () => {
  expect(spoken('## Done\n\nThe **total** is `right` now, see [the test](src/a.ts).\n\n```ts\nconst a = 1;\n```\n- One\n- Two https://a.b/c')).toBe('Done.\nThe total is right now, see the test.\nCode.\nOne.\nTwo link');
  expect(spoken('a ~~~\n```\nnever closed')).not.toContain('never closed');
});
it('reads one reply at a time and stops on the second press', async () => {
  const user = userEvent.setup();
  let end!: () => void;
  api.readAloud.mockImplementation((text?: string) => (text ? new Promise<void>(resolve => { end = resolve; }) : Promise.resolve()));
  render(<><ReadAloud id="a" text="First" /><ReadAloud id="b" text="Second" /></>);
  await user.click(screen.getAllByRole('button')[0]);
  expect(screen.getByRole('button', { name: 'Stop reading' })).toBeInTheDocument();
  const first = end;
  await user.click(screen.getByRole('button', { name: 'Read aloud' }));
  await act(async () => first());
  expect(screen.getAllByRole('button')[1]).toHaveAccessibleName('Stop reading');
  await user.click(screen.getByRole('button', { name: 'Stop reading' }));
  expect(api.readAloud).toHaveBeenLastCalledWith();
  expect(screen.queryByRole('button', { name: 'Stop reading' })).toBeNull();
});
