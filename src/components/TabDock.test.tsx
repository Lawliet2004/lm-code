import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { TabDock } from './TabDock';

it('shows only the four sidebar shortcuts in order and opens their pages', async () => {
  const onPage = vi.fn();
  const { rerender } = render(<TabDock page="chat" onPage={onPage} />);
  const nav = screen.getByRole('navigation', { name: 'Main navigation' });
  const buttons = within(nav).getAllByRole('button');
  expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
    'Open settings', 'Pull requests', 'Issues', 'Usage limits',
  ]);
  expect(nav.querySelector('[aria-current]')).toBeNull();
  for (const button of buttons) await userEvent.click(button);
  expect(onPage.mock.calls).toEqual([['general'], ['pull-requests'], ['issues'], ['usage']]);
  rerender(<TabDock page="issues" onPage={onPage} />);
  expect(buttons[2]).toHaveAttribute('aria-current', 'page');
  rerender(<TabDock page="appearance" onPage={onPage} />);
  expect(buttons[0]).toHaveAttribute('aria-current', 'page');
});
