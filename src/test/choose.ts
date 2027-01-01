import { fireEvent, screen } from '@testing-library/react';

/** Picks from one of the app's own lists, by the words the person reads. */
export function choose(label: string | RegExp, option: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}
/** What a list shows without opening it. */
export const chosen = (label: string | RegExp) => screen.getByRole('combobox', { name: label });
