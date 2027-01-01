import { beforeEach, describe, expect, it } from 'vitest';
import {
  bindingsFor, canOverlap, COMMANDS, commandsFor, conflicts, exportOverrides, importOverrides, isMac, labelFor, loadOverrides, matchesShortcut, parseShortcut,
  parseWhen, recordShortcut, rulesFor, saveOverrides, setBindings, shortcutLabel, shortcutProblem, shortcutText, whenHolds, type Context, type KeyPress,
} from './keybindings';

const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
const nowhere: Context = { terminalFocus: false, editorFocus: false, composerFocus: false, textFocus: false, panelFocus: false, panelOpen: false, threadOpen: false, running: false, dialogOpen: false, isMac: false };
const matches = (event: KeyPress, text: string, mac = false) => matchesShortcut(event, parseShortcut(text)!, mac);

beforeEach(() => localStorage.clear());

describe('reading shortcuts', () => {
  it('accepts other names and orders, and writes one form', () => {
    expect(shortcutText(parseShortcut('Shift+Ctrl+P')!)).toBe('ctrl+shift+p');
    expect(shortcutText(parseShortcut('cmd+option+up')!)).toBe('meta+alt+arrowup');
    expect(shortcutText(parseShortcut('mod++')!)).toBe('mod++');
    expect(shortcutText(parseShortcut('+')!)).toBe('+');
  });
  it('refuses text that is not a shortcut', () => {
    for (const text of ['', 'ctrl', 'ctrl+', 'ctrl+foo', 'hyper+p', 'p+ctrl', 'x'.repeat(80)]) expect(parseShortcut(text)).toBeUndefined();
  });
  it('labels keys the way each system does', () => {
    expect(shortcutLabel('mod+shift+p', false)).toBe('Ctrl+Shift+P');
    expect(shortcutLabel('mod+shift+p', true)).toBe('⇧⌘P');
    expect(shortcutLabel('alt+arrowup', false)).toBe('Alt+↑');
  });
});

describe('matching key presses', () => {
  it('uses Ctrl or ⌘ by system, and needs every modifier', () => {
    expect(matches(press('k', { ctrlKey: true }), 'mod+k')).toBe(true);
    expect(matches(press('k', { metaKey: true }), 'mod+k')).toBe(false);
    expect(matches(press('k', { metaKey: true }), 'mod+k', true)).toBe(true);
    expect(matches(press('K', { ctrlKey: true, shiftKey: true }), 'mod+k')).toBe(false);
    expect(matches(press('k', { ctrlKey: true, altKey: true }), 'mod+k')).toBe(false);
  });
  it('works on layouts that type another character', () => {
    expect(matches(press('л', { code: 'KeyK', ctrlKey: true }), 'mod+k')).toBe(true);
    expect(matches(press('!', { code: 'Digit1', ctrlKey: true, shiftKey: true }), 'mod+shift+1')).toBe(true);
    // Option types a symbol on a Mac.
    expect(matches(press('∫', { code: 'KeyB', metaKey: true, altKey: true }), 'mod+alt+b', true)).toBe(true);
    // On AZERTY the key that types "a" counts, not the one where a US keyboard has it.
    expect(matches(press('q', { code: 'KeyA', ctrlKey: true }), 'mod+a')).toBe(false);
  });
  it('lets a symbol that needs Shift match on its own', () => {
    expect(matches(press('+', { code: 'Equal', ctrlKey: true, shiftKey: true }), 'mod++')).toBe(true);
    expect(matches(press('+', { code: 'NumpadAdd', ctrlKey: true }), 'mod++')).toBe(true);
    expect(matches(press('0', { code: 'Numpad0', ctrlKey: true }), 'mod+0')).toBe(true);
    expect(matches(press('{', { code: 'BracketLeft', ctrlKey: true, shiftKey: true }), 'mod+shift+[')).toBe(true);
  });
  it('records what was pressed, and waits for more than a modifier', () => {
    expect(recordShortcut(press('Control', { ctrlKey: true }), false)).toBeUndefined();
    expect(recordShortcut(press('Dead', { ctrlKey: true }), false)).toBeUndefined();
    expect(recordShortcut(press('P', { code: 'KeyP', ctrlKey: true, shiftKey: true }), false)).toBe('mod+shift+p');
    expect(recordShortcut(press('ArrowUp', { altKey: true }), false)).toBe('alt+arrowup');
    expect(recordShortcut(press('p', { metaKey: true }), true)).toBe('mod+p');
    expect(recordShortcut(press('F5'), false)).toBe('f5');
  });
  it('explains shortcuts that would get in the way', () => {
    expect(shortcutProblem('p')).toMatch(/typing/);
    expect(shortcutProblem('shift+p')).toMatch(/typing/);
    expect(shortcutProblem('mod+c')).toMatch(/editing/);
    expect(shortcutProblem('mod+q', true)).toMatch(/macOS/);
    expect(shortcutProblem('alt+f4', false)).toMatch(/closes/);
    expect(shortcutProblem('f5')).toBeUndefined();
    expect(shortcutProblem('mod+alt+x')).toBeUndefined();
  });
});

describe('conditions', () => {
  it('reads and, or, not and brackets', () => {
    expect(whenHolds('composerFocus && !running', { composerFocus: true })).toBe(true);
    expect(whenHolds('composerFocus && !running', { composerFocus: true, running: true })).toBe(false);
    expect(whenHolds('(running || panelOpen) && threadOpen', { panelOpen: true, threadOpen: true })).toBe(true);
    expect(whenHolds('', {})).toBe(true);
  });
  it('names the mistake, and an unreadable condition never holds', () => {
    expect(parseWhen('composerFocus &&')).toEqual({ error: 'The condition is not finished.' });
    expect(parseWhen('(running')).toEqual({ error: 'A bracket is not closed.' });
    expect(parseWhen('sunny')).toEqual({ error: 'There is no condition called “sunny”.' });
    expect(parseWhen('running running')).toHaveProperty('error');
    expect(whenHolds('sunny', {})).toBe(false);
  });
  it('knows which conditions exclude each other', () => {
    expect(canOverlap('composerFocus', 'terminalFocus')).toBe(false);
    expect(canOverlap('composerFocus', '!textFocus')).toBe(false);
    expect(canOverlap('running', 'composerFocus')).toBe(true);
    expect(canOverlap(undefined, 'composerFocus')).toBe(true);
  });
});

describe('commands', () => {
  it('have unique names, readable keys and valid conditions', () => {
    expect(new Set(COMMANDS.map(command => command.id)).size).toBe(COMMANDS.length);
    for (const command of COMMANDS) for (const binding of command.keys) {
      expect(parseShortcut(binding.key), `${command.id} ${binding.key}`).toBeDefined();
      expect(shortcutProblem(binding.key, isMac, command.yields), command.id).toBeUndefined();
      if (binding.when) expect(parseWhen(binding.when), command.id).not.toHaveProperty('error');
    }
  });
  it('do not clash by default', () => {
    for (const command of COMMANDS) for (const binding of command.keys) expect(conflicts(command.id, binding, {}), `${command.id} ${binding.key}`).toEqual([]);
  });
  it('let a changed shortcut win over a default one', () => {
    setBindings('panel.media', [{ key: 'mod+k' }]);
    const event = press('k', { ctrlKey: true });
    expect(commandsFor(event, nowhere, rulesFor(loadOverrides()))).toEqual(['panel.media', 'threads.search']);
    expect(conflicts('panel.media', { key: 'mod+k' }, loadOverrides())).toEqual(['Search threads']);
    expect(labelFor('panel.media')).toBe('Ctrl+K');
  });
  it('follow the situation', () => {
    const rules = rulesFor({});
    expect(commandsFor(press('s', { ctrlKey: true }), { ...nowhere, composerFocus: true, textFocus: true }, rules)).toEqual(['composer.stash']);
    expect(commandsFor(press('s', { ctrlKey: true }), nowhere, rules)).toEqual([]);
    expect(commandsFor(press('k', { ctrlKey: true }), { ...nowhere, terminalFocus: true }, rules)).toEqual([]);
  });
});

describe('saved changes', () => {
  it('store only what differs, and an empty list means no shortcut', () => {
    setBindings('sidebar.toggle', []);
    expect(bindingsFor('sidebar.toggle')).toEqual([]);
    expect(labelFor('sidebar.toggle')).toBe('');
    setBindings('sidebar.toggle', bindingsFor('sidebar.toggle', {}));
    expect(localStorage.length).toBe(0);
  });
  it('survive damaged storage', () => {
    localStorage.setItem('lmcode.keybindings.v1', '{"sidebar.toggle":[{"key":"nonsense"},{"key":"Alt+B","when":"sunny"}],"other":7}');
    expect(loadOverrides()).toEqual({ 'sidebar.toggle': [{ key: 'alt+b' }] });
    localStorage.setItem('lmcode.keybindings.v1', 'not json');
    expect(loadOverrides()).toEqual({});
  });
  it('go to text and back', () => {
    setBindings('sidebar.toggle', []);
    setBindings('panel.terminal', [{ key: 'alt+t', when: '!editorFocus' }, { key: 'f9' }]);
    const text = exportOverrides();
    const before = loadOverrides();
    saveOverrides({});
    expect(importOverrides(text)).toEqual(before);
  });
  it('refuse text with a mistake, and say where', () => {
    expect(() => importOverrides('{')).toThrow('not valid JSON');
    expect(() => importOverrides('{}')).toThrow('list');
    expect(() => importOverrides('[{"command":"nope","key":"mod+k"}]')).toThrow('Entry 1: there is no command “nope”');
    expect(() => importOverrides('[{"command":"sidebar.toggle","key":"mod+k"},{"command":"sidebar.toggle","key":"x+y"}]')).toThrow('Entry 2');
    expect(() => importOverrides('[{"command":"sidebar.toggle","key":"mod+k","when":"sunny"}]')).toThrow('sunny');
  });
});
