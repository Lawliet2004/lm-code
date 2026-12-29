import { fireEvent, render, screen } from '@testing-library/react';
import { lazy } from 'react';
import { expect, it, vi } from 'vitest';
import { Section } from './Section';

it('keeps a render error inside the section and can try again', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let broken = true;
  const Page = () => { if (broken) throw new Error('bad data'); return <p>Usage page</p>; };
  render(<><p>Running chat</p><Section name="Usage"><Page /></Section></>);
  expect(screen.getByText('Running chat')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Usage could not be shown');
  expect(screen.getByRole('alert')).toHaveTextContent('bad data');
  broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByText('Usage page')).toBeVisible();
  log.mockRestore();
});

it('starts clean for another page and says what is opening', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = () => { throw new Error('bad data'); };
  const Never = lazy(() => new Promise<never>(() => {}));
  const view = render(<Section key="a" name="Usage"><Broken /></Section>);
  view.rerender(<Section key="b" name="Git"><Never /></Section>);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Opening Git…');
  log.mockRestore();
});
