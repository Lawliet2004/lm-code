import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCommands, useShortcutState } from '../hooks/useKeybindings';
import { loadOverrides, setBindings } from '../lib/keybindings';
import { saveProjectActions } from '../lib/projectSettings';
import { KeybindingsSettings } from './KeybindingsSettings';

beforeEach(() => localStorage.clear());
const row = (name: string) => screen.getByText(name).closest<HTMLElement>('.kb-row')!;
const change = async (name: string, keys: string) => {
  await userEvent.click(within(row(name)).getByRole('button', { name: new RegExp(`^Change ${keys.replace(/[+]/g, '\\+')} for`) }));
  return screen.getByRole('dialog', { name: `Shortcut for ${name}` });
};

describe('KeybindingsSettings', () => {
  it('changes a shortcut by pressing it, and the app follows at once', async () => {
    const toggled = vi.fn();
    renderHook(() => useCommands({ 'sidebar.toggle': toggled }));
    render(<KeybindingsSettings />);
    const editor = await change('Show or hide the sidebar', 'Ctrl+B');
    fireEvent.keyDown(within(editor).getByRole('button', { name: /^Press the new shortcut/ }), { key: 'y', ctrlKey: true, altKey: true });
    expect(within(editor).getByRole('status')).toHaveTextContent('Free to use');
    expect(toggled).not.toHaveBeenCalled();
    await userEvent.click(within(editor).getByRole('button', { name: 'Save' }));
    expect(loadOverrides()['sidebar.toggle']).toEqual([{ key: 'mod+alt+y', when: '!terminalFocus' }]);
    expect(within(row('Show or hide the sidebar')).getByText('Changed')).toBeVisible();
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(toggled).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true, altKey: true });
    expect(toggled).toHaveBeenCalledOnce();
  });

  it('warns about a clash and refuses keys that would block typing', async () => {
    render(<KeybindingsSettings />);
    const editor = await change('Open Usage', 'Ctrl+U');
    const field = within(editor).getByRole('button', { name: /^Press the new shortcut/ });
    fireEvent.keyDown(field, { key: 'g' });
    expect(within(editor).getByRole('status')).toHaveTextContent('typing would trigger it');
    expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.keyDown(field, { key: 'k', ctrlKey: true });
    expect(within(editor).getByRole('status')).toHaveTextContent('Also used by: Search threads. Yours will win.');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(within(row('Search threads')).getByText(/Also: Open Usage/)).toBeVisible();
    expect(screen.getByText(/2 commands share a shortcut/)).toBeVisible();
  });

  it('removes, adds and resets from the menu', async () => {
    render(<KeybindingsSettings />);
    const options = async (item: string) => {
      await userEvent.click(screen.getByRole('button', { name: 'Options for New thread' }));
      await userEvent.click(screen.getByRole('menuitem', { name: item }));
    };
    await options('Remove shortcuts');
    expect(loadOverrides()).toEqual({ 'thread.new': [] });
    expect(within(row('New thread')).getByRole('button', { name: 'Add a shortcut for New thread' })).toBeInTheDocument();
    await options('Reset to default');
    expect(loadOverrides()).toEqual({});
  });

  it('finds commands by name, by keys and by what changed', async () => {
    act(() => setBindings('theme.toggle', [{ key: 'f8' }]));
    render(<KeybindingsSettings />);
    const search = screen.getByRole('searchbox', { name: 'Search shortcuts' });
    await userEvent.type(search, 'console');
    expect(await screen.findByText('Open a terminal')).toBeVisible();
    expect(screen.queryByText('New thread')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Search by pressing keys' }));
    fireEvent.keyDown(search, { key: 'n', ctrlKey: true });
    expect(screen.getByText('New thread')).toBeVisible();
    expect(screen.queryByText('Open a terminal')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Show' }));
    await userEvent.click(screen.getByRole('option', { name: 'Changed by you' }));
    expect(screen.getByText('Switch between light and dark')).toBeVisible();
    expect(screen.queryByText('New thread')).toBeNull();
  });

  it('takes shortcuts as text and keeps the old ones when the text is wrong', async () => {
    render(<KeybindingsSettings />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit as text' }));
    const text = screen.getByRole('textbox', { name: 'Shortcuts' });
    fireEvent.change(text, { target: { value: '[{"command":"panel.files","key":"oops"}]' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Entry 1: “oops” is not a shortcut.');
    expect(loadOverrides()).toEqual({});
    fireEvent.change(text, { target: { value: '[{"command":"panel.files","key":"alt+p"}]' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(loadOverrides()).toEqual({ 'panel.files': [{ key: 'alt+p' }] });
    expect(screen.queryByRole('textbox', { name: 'Shortcuts' })).toBeNull();
  });

  it('lists the shortcuts of this project', () => {
    saveProjectActions('/work', [{ id: 'a', name: 'Dev server', command: 'npm run dev', shortcut: 'Ctrl+Alt+D' }]);
    render(<KeybindingsSettings projectPath="/work" />);
    expect(screen.getByText('Run Dev server')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Ctrl+Alt+D' })).toBeVisible();
  });
});

describe('the shortcut listener', () => {
  it('asks the newest answer first and passes on when it does not apply', () => {
    const calls: string[] = [];
    let applies = false;
    renderHook(() => useCommands({ 'thread.new': () => { calls.push('app'); } }));
    renderHook(() => useCommands({ 'thread.new': () => { calls.push('panel'); return applies; } }));
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    applies = true;
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    expect(calls).toEqual(['panel', 'app', 'panel']);
  });

  it('leaves unanswered keys to the page, and runs once while a key is held', () => {
    const run = vi.fn();
    renderHook(() => useCommands({ 'usage.open': run }));
    expect(fireEvent.keyDown(window, { key: 'k', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'u', ctrlKey: true })).toBe(false);
    fireEvent.keyDown(window, { key: 'u', ctrlKey: true, repeat: true });
    expect(run).toHaveBeenCalledOnce();
  });

  it('answers in a terminal only for commands that do not take keys from the shell', () => {
    const palette = vi.fn();
    const search = vi.fn();
    renderHook(() => useCommands({ 'palette.open': palette, 'threads.search': search }));
    render(<div className="terminal-host"><textarea aria-label="shell" onKeyDown={event => event.stopPropagation()} /></div>);
    fireEvent.keyDown(screen.getByLabelText('shell'), { key: 'k', ctrlKey: true });
    fireEvent.keyDown(screen.getByLabelText('shell'), { key: 'P', ctrlKey: true, shiftKey: true });
    expect(search).not.toHaveBeenCalled();
    expect(palette).toHaveBeenCalledOnce();
  });

  it('runs a project action by its shortcut', () => {
    const run = vi.fn();
    const actions = [{ id: 'action.a', title: 'Run Dev', key: 'mod+alt+d', run }];
    renderHook(() => { useShortcutState({ running: false, threadOpen: false }, actions); useCommands({ 'palette.open': () => {} }); });
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, altKey: true });
    expect(run).toHaveBeenCalledOnce();
  });
});
