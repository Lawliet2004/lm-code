import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CommandPalette } from './CommandPalette';
import type { PaletteCommand } from '../lib/paletteCommands';

const setup = (commands: PaletteCommand[]) => {
  const onClose = vi.fn();
  render(<CommandPalette open onClose={onClose} commands={commands} />);
  // jsdom does not open modal dialogs, so their content is hidden.
  return { onClose, input: screen.getByRole('combobox', { hidden: true }) };
};
const selected = () => document.querySelector('[aria-selected="true"]')?.id;

it('skips unavailable commands from the keyboard and says why on their rows', () => {
  const run = vi.fn();
  const blocked = vi.fn();
  const { input, onClose } = setup([
    { id: 'a', label: 'Rename thread', run: blocked, disabled: 'Open a thread first' },
    { id: 'b', label: 'New thread', run },
    { id: 'c', label: 'Duplicate thread', run: blocked, disabled: 'Wait for the response to finish' },
    { id: 'd', label: 'Toggle sidebar', run: vi.fn() },
  ]);
  expect(selected()).toBe('command-b');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(selected()).toBe('command-d');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(selected()).toBe('command-b');
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(selected()).toBe('command-d');
  expect(document.getElementById('command-a')).toHaveTextContent('Open a thread first');
  fireEvent.mouseMove(document.getElementById('command-a')!);
  expect(selected()).toBe('command-d');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(run).toHaveBeenCalledOnce();
  expect(blocked).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it('does nothing on Enter when every match is unavailable', () => {
  const run = vi.fn();
  const { input, onClose } = setup([{ id: 'a', label: 'Rename thread', run, disabled: 'Open a thread first' }]);
  expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('None of these commands can run right now.');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(run).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('bounds a long list and says how to reach the rest', () => {
  setup(Array.from({ length: 250 }, (_, i) => ({ id: `c${i}`, label: `Command ${i}`, run: vi.fn() })));
  expect(screen.getAllByRole('option', { hidden: true })).toHaveLength(100);
  expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('Showing 100 of 250');
});
