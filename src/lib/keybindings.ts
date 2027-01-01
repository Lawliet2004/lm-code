import { useSyncExternalStore } from 'react';

/**
 * Every keyboard shortcut of the app. A command has default keys and the person
 * can replace them. One listener (`useKeybindings`) turns a key press into a
 * command, so a changed shortcut works everywhere and is shown everywhere.
 */

export const KEYBINDINGS_STORAGE_KEY = 'lmcode.keybindings.v1';
const CHANGED = 'lmcode-keybindings-changed';
const MAX_BINDINGS = 6;
const MAX_WHEN = 200;

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** `when` names the situation, so one key can mean two things. */
export interface Binding { key: string; when?: string }
export interface Command {
  id: string;
  title: string;
  group: string;
  keys: Binding[];
  /** Other words people search for. */
  keywords?: string;
  /** It steps back by itself while a text field can use the key. */
  yields?: boolean;
}

export const CONDITIONS = [
  ['terminalFocus', 'The terminal has the keyboard'],
  ['editorFocus', 'A code editor has the keyboard'],
  ['composerFocus', 'The message box has the keyboard'],
  ['textFocus', 'Any text field has the keyboard'],
  ['panelFocus', 'The side panel has the keyboard'],
  ['panelOpen', 'The side panel is open'],
  ['threadOpen', 'A thread is open'],
  ['running', 'The open thread is working'],
  ['dialogOpen', 'Settings or another dialog is open'],
  ['isMac', 'This is a Mac'],
] as const;
export type Condition = (typeof CONDITIONS)[number][0];
export type Context = Record<Condition, boolean>;
const NAMES = new Set<string>(CONDITIONS.map(([name]) => name));

/** Text fields keep these keys for themselves, and shells use them. */
const OUT = '!terminalFocus';
const CALM = '!terminalFocus && !dialogOpen';
const FREE = '!textFocus && !terminalFocus && !dialogOpen';
const many = (when: string, ...keys: string[]) => keys.map(key => ({ key, when }));

export const COMMANDS: readonly Command[] = [
  { id: 'palette.open', title: 'Open the command palette', group: 'General', keys: [{ key: 'mod+shift+p' }], keywords: 'actions run' },
  { id: 'threads.search', title: 'Search threads', group: 'General', keys: many(OUT, 'mod+k'), keywords: 'find messages' },
  { id: 'settings.open', title: 'Open Settings', group: 'General', keys: [{ key: 'mod+,' }], keywords: 'preferences' },
  { id: 'settings.keybindings', title: 'Show keyboard shortcuts', group: 'General', keys: many('!terminalFocus && !editorFocus', 'mod+/'), keywords: 'keybindings hotkeys help' },
  { id: 'usage.open', title: 'Open Usage', group: 'General', keys: many(OUT, 'mod+u'), keywords: 'limits cost tokens' },
  { id: 'pulls.open', title: 'Open Pull requests', group: 'General', keys: [], keywords: 'github review' },
  { id: 'issues.open', title: 'Open Issues', group: 'General', keys: [], keywords: 'github bugs' },
  { id: 'theme.toggle', title: 'Switch between light and dark', group: 'General', keys: many(OUT, 'mod+alt+shift+a'), keywords: 'appearance theme' },
  { id: 'app.quit', title: 'Quit LM Code', group: 'General', keys: many(OUT, 'mod+q'), keywords: 'close exit leave' },
  { id: 'theme.noCss', title: 'Turn custom CSS on or off', group: 'General', keys: [{ key: 'mod+alt+shift+c' }], keywords: 'appearance style recover hidden' },

  { id: 'sidebar.toggle', title: 'Show or hide the sidebar', group: 'Layout', keys: many(OUT, 'mod+b') },
  { id: 'details.toggle', title: 'Show or hide thread details', group: 'Layout', keys: [{ key: 'mod+shift+b' }] },
  { id: 'panel.toggle', title: 'Show or hide the side panel', group: 'Layout', keys: [{ key: 'mod+alt+b' }], keywords: 'right workspace' },
  { id: 'panel.maximize', title: 'Maximize or restore the side panel', group: 'Layout', keys: [{ key: 'mod+alt+e' }], keywords: 'expand full width' },
  { id: 'panel.closeTab', title: 'Close the current panel tab', group: 'Layout', keys: many('panelOpen && !terminalFocus && !dialogOpen', 'mod+w') },
  { id: 'panel.nextTab', title: 'Next panel tab', group: 'Layout', keys: many('panelOpen && !dialogOpen', 'mod+alt+arrowright') },
  { id: 'panel.previousTab', title: 'Previous panel tab', group: 'Layout', keys: many('panelOpen && !dialogOpen', 'mod+alt+arrowleft') },
  { id: 'panel.reopenTab', title: 'Reopen the last closed panel tab', group: 'Layout', keys: many('!terminalFocus && !dialogOpen', 'mod+shift+t'), keywords: 'restore undo browser file' },
  { id: 'focus.next', title: 'Go to the next area', group: 'Layout', keys: [{ key: 'f6', when: '!terminalFocus' }, { key: 'mod+f6' }], keywords: 'keyboard focus sidebar thread message panel region' },
  { id: 'focus.previous', title: 'Go to the previous area', group: 'Layout', keys: [{ key: 'shift+f6', when: '!terminalFocus' }, { key: 'mod+shift+f6' }], keywords: 'keyboard focus region' },
  { id: 'zoom.in', title: 'Zoom in', group: 'Layout', keys: [{ key: 'mod+=' }, { key: 'mod++' }], keywords: 'larger bigger' },
  { id: 'zoom.out', title: 'Zoom out', group: 'Layout', keys: [{ key: 'mod+-' }], keywords: 'smaller' },
  { id: 'zoom.reset', title: 'Reset zoom', group: 'Layout', keys: [{ key: 'mod+0' }], keywords: '100%' },

  { id: 'panel.terminal', title: 'Open a terminal', group: 'Panels', keys: many('!editorFocus && !dialogOpen', 'mod+`', 'mod+j'), keywords: 'shell console' },
  { id: 'panel.files', title: 'Open files', group: 'Panels', keys: many('!terminalFocus && !editorFocus && !dialogOpen', 'mod+p'), keywords: 'editor explorer' },
  { id: 'panel.review', title: 'Open the diff', group: 'Panels', keys: many(CALM, 'mod+shift+g'), keywords: 'git review changes' },
  { id: 'panel.browser', title: 'Open the browser', group: 'Panels', keys: many('!terminalFocus && !editorFocus && !dialogOpen', 'mod+t'), keywords: 'web preview' },
  { id: 'panel.device', title: 'Open a phone or simulator', group: 'Panels', keys: [], keywords: 'device android ios emulator' },
  { id: 'panel.media', title: 'Open project media', group: 'Panels', keys: many(CALM, 'mod+shift+m'), keywords: 'images video' },
  { id: 'panel.sidechat', title: 'Open a side chat', group: 'Panels', keys: many(CALM, 'mod+shift+s') },
  { id: 'editor.open', title: 'Open the project in your editor', group: 'Panels', keys: many(OUT, 'mod+o'), keywords: 'vscode external' },

  { id: 'thread.new', title: 'New thread', group: 'Threads', keys: many(OUT, 'mod+n'), keywords: 'chat start' },
  { id: 'thread.next', title: 'Next thread', group: 'Threads', keys: [{ key: 'mod+shift+]', when: '!dialogOpen' }, { key: 'ctrl+tab', when: '!dialogOpen' }], keywords: 'switch below' },
  { id: 'thread.previous', title: 'Previous thread', group: 'Threads', keys: [{ key: 'mod+shift+[', when: '!dialogOpen' }, { key: 'ctrl+shift+tab', when: '!dialogOpen' }], keywords: 'switch above' },
  { id: 'history.back', title: 'Go back', group: 'Threads', keys: many('!terminalFocus && !editorFocus && !dialogOpen', 'mod+['), keywords: 'last visited' },
  { id: 'history.forward', title: 'Go forward', group: 'Threads', keys: many('!terminalFocus && !editorFocus && !dialogOpen', 'mod+]') },
  ...Array.from({ length: 9 }, (_, index): Command => ({
    id: `thread.jump${index + 1}`, title: `Open thread ${index + 1} in the sidebar`, group: 'Threads', keys: many(CALM, `mod+${index + 1}`), keywords: 'jump switch number',
  })),
  { id: 'thread.find', title: 'Find in the open thread', group: 'Threads', keys: many('!terminalFocus && !editorFocus && !panelFocus && !dialogOpen', 'mod+f'), keywords: 'search text' },
  { id: 'thread.stop', title: 'Stop the response', group: 'Threads', keys: many('running && !dialogOpen', 'mod+.'), keywords: 'cancel interrupt' },
  { id: 'thread.rename', title: 'Rename the thread', group: 'Threads', keys: many(FREE, 'f2'), keywords: 'title' },
  { id: 'thread.pin', title: 'Pin or unpin the thread', group: 'Threads', keys: many(CALM, 'mod+alt+p') },
  { id: 'thread.settle', title: 'Settle or reopen the thread', group: 'Threads', keys: many(CALM, 'mod+alt+s'), keywords: 'done finish' },
  { id: 'thread.archive', title: 'Archive the thread', group: 'Threads', keys: [] },
  { id: 'thread.undo', title: 'Undo archiving, settling, snoozing or trashing', group: 'Threads', keys: many('!terminalFocus && !editorFocus && !dialogOpen', 'mod+z'), keywords: 'restore back revert', yields: true },
  { id: 'thread.select', title: 'Select threads in the sidebar', group: 'Threads', keys: [], keywords: 'multiple bulk several pick' },
  { id: 'thread.window', title: 'Open the thread in its own window', group: 'Threads', keys: [], keywords: 'pop out' },
  { id: 'thread.duplicate', title: 'Duplicate the thread', group: 'Threads', keys: [], keywords: 'fork copy' },
  { id: 'thread.reviewTurn', title: 'Review what the latest turn changed', group: 'Threads', keys: [], keywords: 'diff' },

  { id: 'composer.focus', title: 'Go to the message box', group: 'Composer', keys: many('!terminalFocus && !dialogOpen && !composerFocus', 'mod+l'), keywords: 'write prompt' },
  { id: 'composer.stash', title: 'Stash the draft, or restore one', group: 'Composer', keys: many('composerFocus', 'mod+s'), keywords: 'save prompt' },
  { id: 'composer.screenshot', title: 'Add a screenshot to the message', group: 'Composer', keys: many(CALM, 'alt+shift+s'), keywords: 'capture window screen picture' },
  { id: 'composer.model', title: 'Choose a model', group: 'Composer', keys: many(CALM, 'mod+alt+m'), keywords: 'agent account picker' },
  { id: 'composer.effortUp', title: 'More reasoning effort', group: 'Composer', keys: many(CALM, 'ctrl+shift+.'), keywords: 'think' },
  { id: 'composer.effortDown', title: 'Less reasoning effort', group: 'Composer', keys: many(CALM, 'ctrl+shift+,'), keywords: 'think' },
  { id: 'composer.permissions', title: 'Change the permission mode', group: 'Composer', keys: many(CALM, 'mod+shift+a'), keywords: 'approval access' },
  { id: 'composer.plan', title: 'Plan before acting, on or off', group: 'Composer', keys: [], keywords: 'plan mode' },
  { id: 'voice.toggle', title: 'Start or stop Live Voice', group: 'Composer', keys: [{ key: 'alt+shift+v' }], keywords: 'microphone speech' },
];
const BY_ID = new Map(COMMANDS.map(command => [command.id, command]));

/* Keys ---------------------------------------------------------------- */

const MODIFIERS = ['mod', 'ctrl', 'meta', 'alt', 'shift'] as const;
type Modifier = (typeof MODIFIERS)[number];
const ALIASES: Record<string, string> = {
  cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', control: 'ctrl', option: 'alt', opt: 'alt',
  esc: 'escape', return: 'enter', del: 'delete', ins: 'insert', plus: '+', ' ': 'space',
  up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', pgup: 'pageup', pgdn: 'pagedown',
};
const NAMED = new Set(['enter', 'escape', 'tab', 'space', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown',
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`)]);
/** What a physical key types without a modifier, on a US keyboard. */
const CODES: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backquote: '`', Minus: '-', Equal: '=', Semicolon: ';', Quote: "'", Backslash: '\\',
  NumpadAdd: '+', NumpadSubtract: '-', NumpadMultiply: '*', NumpadDivide: '/', NumpadDecimal: '.', NumpadEnter: 'enter',
};

export interface Shortcut { modifiers: ReadonlySet<Modifier>; key: string }

/** Reads `mod+shift+p`. Nothing comes back for text that is not a shortcut. */
export function parseShortcut(text: string): Shortcut | undefined {
  const value = text.trim().toLowerCase();
  if (!value || value.length > 64) return undefined;
  // The plus sign separates the parts and is a key itself.
  const parts = value === '+' ? ['+'] : value.endsWith('++') ? [...value.slice(0, -2).split('+'), '+'] : value.split('+');
  const modifiers = new Set<Modifier>();
  let key = '';
  for (const [index, raw] of parts.entries()) {
    const part = ALIASES[raw.trim()] ?? raw.trim();
    if (index < parts.length - 1) {
      if (!(MODIFIERS as readonly string[]).includes(part)) return undefined;
      modifiers.add(part as Modifier);
    } else key = part;
  }
  if (!NAMED.has(key) && [...key].length !== 1) return undefined;
  return { modifiers, key };
}

export function shortcutText({ modifiers, key }: Shortcut) {
  return [...MODIFIERS.filter(name => modifiers.has(name)), key].join('+');
}

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** Every name the pressed key goes by. The layout decides first, then its place on the keyboard. */
function pressedKeys(event: KeyPress): Set<string> {
  const typed = ALIASES[event.key.toLowerCase()] ?? event.key.toLowerCase();
  const keys = new Set([typed]);
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase();
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1];
  // Cyrillic and similar layouts, and Option on a Mac, type something else.
  if (letter && !/^[a-z]$/.test(typed)) keys.add(letter);
  if (digit) keys.add(digit);
  const symbol = CODES[event.code];
  if (symbol && !/^[a-z0-9]$/.test(typed)) keys.add(symbol);
  return keys;
}

export function matchesShortcut(event: KeyPress, shortcut: Shortcut, mac = isMac): boolean {
  const has = (name: Modifier) => shortcut.modifiers.has(name);
  if (event.ctrlKey !== (has('ctrl') || (has('mod') && !mac))) return false;
  if (event.metaKey !== (has('meta') || (has('mod') && mac))) return false;
  if (event.altKey !== has('alt')) return false;
  if (!pressedKeys(event).has(shortcut.key)) return false;
  // "+" and "?" already need Shift on many keyboards.
  return event.shiftKey === has('shift') || (event.shiftKey && !has('shift') && event.key === shortcut.key && !/^[a-z0-9]$/i.test(shortcut.key) && !NAMED.has(shortcut.key));
}

/** The shortcut a key press stands for, once a key other than a modifier is down. */
export function recordShortcut(event: KeyPress, mac = isMac): string | undefined {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Process', 'Unidentified', 'Fn'].includes(event.key)) return undefined;
  const typed = ALIASES[event.key.toLowerCase()] ?? event.key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase();
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1];
  const key = NAMED.has(typed) || /^[a-z0-9]$/.test(typed) ? typed : letter ?? digit ?? CODES[event.code] ?? typed;
  if (!NAMED.has(key) && [...key].length !== 1) return undefined;
  const modifiers = new Set<Modifier>();
  if (mac ? event.metaKey : event.ctrlKey) modifiers.add('mod');
  if (mac && event.ctrlKey) modifiers.add('ctrl');
  if (!mac && event.metaKey) modifiers.add('meta');
  if (event.altKey) modifiers.add('alt');
  if (event.shiftKey) modifiers.add('shift');
  return shortcutText({ modifiers, key });
}

/** Why this shortcut would get in the way, or nothing. */
export function shortcutProblem(text: string, mac = isMac, yields = false): string | undefined {
  const shortcut = parseShortcut(text);
  if (!shortcut) return 'Press a key together with Ctrl, Alt or ⌘.';
  const { modifiers, key } = shortcut;
  const alone = ![...modifiers].some(name => name !== 'shift');
  if (alone && !/^f\d+$/.test(key)) return 'Add Ctrl, Alt or ⌘, or use a function key. Otherwise typing would trigger it.';
  if (!mac && modifiers.has('alt') && modifiers.size === 1 && key === 'f4') return 'Your system closes the window with this.';
  if (mac && modifiers.has('mod') && modifiers.size === 1 && ['q', 'h', 'm'].includes(key)) return 'macOS uses this for every app.';
  if (!yields && modifiers.has('mod') && modifiers.size === 1 && ['c', 'v', 'x', 'a', 'z'].includes(key)) return 'Text fields need this for editing.';
  return undefined;
}

const MAC_SIGNS: Record<string, string> = { mod: '⌘', meta: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧' };
const KEY_NAMES: Record<string, string> = {
  arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', enter: 'Enter', escape: 'Esc', tab: 'Tab', space: 'Space', backspace: 'Backspace',
  delete: 'Del', insert: 'Ins', home: 'Home', end: 'End', pageup: 'PgUp', pagedown: 'PgDn',
};
/** The keycaps to draw, in the order and names of this system. */
export function shortcutParts(text: string, mac = isMac): string[] {
  const shortcut = parseShortcut(text);
  if (!shortcut) return [text];
  const order: Modifier[] = mac ? ['ctrl', 'alt', 'shift', 'mod', 'meta'] : ['mod', 'ctrl', 'meta', 'alt', 'shift'];
  const names: Record<string, string> = { mod: 'Ctrl', ctrl: 'Ctrl', meta: 'Super', alt: 'Alt', shift: 'Shift' };
  return [...order.filter(name => shortcut.modifiers.has(name)).map(name => mac ? MAC_SIGNS[name] : names[name]),
    KEY_NAMES[shortcut.key] ?? shortcut.key.toUpperCase()];
}
export const shortcutLabel = (text: string, mac = isMac) => shortcutParts(text, mac).join(mac ? '' : '+');

/* Conditions ---------------------------------------------------------- */

type When = { name: string } | { not: When } | { all: [When, When] } | { any: [When, When] };

/** Reads `composerFocus && !running`. */
export function parseWhen(text: string): When | { error: string } {
  if (text.length > MAX_WHEN) return { error: 'This condition is too long.' };
  const tokens = text.match(/&&|\|\||[!()]|[A-Za-z][\w.]*|\S/g) ?? [];
  let at = 0;
  let error = '';
  const fail = (message: string): When => { error ||= message; return { name: '' }; };
  const atom = (depth: number): When => {
    const token = tokens[at++];
    if (depth > 20) return fail('This condition is nested too deeply.');
    if (token === '!') return { not: atom(depth + 1) };
    if (token === '(') {
      const inner = either(depth + 1);
      return tokens[at++] === ')' ? inner : fail('A bracket is not closed.');
    }
    if (!token || !/^[A-Za-z]/.test(token)) return fail(token ? `“${token}” does not belong here.` : 'The condition is not finished.');
    return NAMES.has(token) ? { name: token } : fail(`There is no condition called “${token}”.`);
  };
  const both = (depth: number): When => {
    let left = atom(depth);
    while (tokens[at] === '&&') { at++; left = { all: [left, atom(depth)] }; }
    return left;
  };
  const either = (depth: number): When => {
    let left = both(depth);
    while (tokens[at] === '||') { at++; left = { any: [left, both(depth)] }; }
    return left;
  };
  const result = either(0);
  if (!error && at < tokens.length) error = `“${tokens[at]}” does not belong here.`;
  return error ? { error } : result;
}

function holds(when: When, context: Partial<Context>): boolean {
  if ('name' in when) return Boolean(context[when.name as Condition]);
  if ('not' in when) return !holds(when.not, context);
  if ('all' in when) return when.all.every(part => holds(part, context));
  return when.any.some(part => holds(part, context));
}
export function whenHolds(when: string | undefined, context: Partial<Context>): boolean {
  if (!when?.trim()) return true;
  const parsed = parseWhen(when);
  return !('error' in parsed) && holds(parsed, context);
}

const FOCUS: Condition[] = ['terminalFocus', 'editorFocus', 'composerFocus'];
/** Whether two conditions can be true at the same moment. */
export function canOverlap(a?: string, b?: string): boolean {
  const used = CONDITIONS.map(([name]) => name).filter(name => new RegExp(`\\b${name}\\b`).test(`${a ?? ''} ${b ?? ''}`));
  for (let mask = 0; mask < 1 << used.length; mask++) {
    const context: Partial<Context> = {};
    used.forEach((name, index) => { context[name] = Boolean(mask & (1 << index)); });
    // The keyboard is in one place at a time, and text fields are text fields.
    if (FOCUS.filter(name => context[name]).length > 1) continue;
    if (used.includes('textFocus') && !context.textFocus && (context.composerFocus || context.editorFocus)) continue;
    if (used.includes('isMac') && context.isMac !== isMac) continue;
    if (whenHolds(a, context) && whenHolds(b, context)) return true;
  }
  return false;
}

/* What the person changed --------------------------------------------- */

export type Overrides = Record<string, Binding[]>;

export function cleanBindings(value: unknown): Binding[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const bindings: Binding[] = [];
  for (const item of value.slice(0, MAX_BINDINGS)) {
    const raw = (item ?? {}) as Record<string, unknown>;
    const shortcut = typeof raw.key === 'string' ? parseShortcut(raw.key) : undefined;
    if (!shortcut) continue;
    const when = typeof raw.when === 'string' && raw.when.trim() && !('error' in parseWhen(raw.when)) ? raw.when.trim() : undefined;
    bindings.push({ key: shortcutText(shortcut), ...(when && { when }) });
  }
  return bindings;
}

let cache: { raw: string | null; value: Overrides } = { raw: null, value: {} };
export function loadOverrides(): Overrides {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEYBINDINGS_STORAGE_KEY); } catch { /* Defaults apply. */ }
  if (raw === cache.raw) return cache.value;
  const value: Overrides = {};
  try {
    for (const [id, entry] of Object.entries(JSON.parse(raw ?? '{}') as Record<string, unknown>)) {
      const bindings = cleanBindings(entry);
      if (bindings) value[id] = bindings;
    }
  } catch { /* Unreadable changes mean the defaults. */ }
  cache = { raw, value };
  return value;
}
export function saveOverrides(next: Overrides) {
  if (Object.keys(next).length) localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(next));
  else localStorage.removeItem(KEYBINDINGS_STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGED));
}
const same = (a: Binding[], b: Binding[]) => a.length === b.length && a.every((item, index) => item.key === b[index].key && (item.when ?? '') === (b[index].when ?? ''));

/** Saves the keys of one command. The defaults are not stored. */
export function setBindings(id: string, bindings: Binding[] | null) {
  const next = { ...loadOverrides() };
  if (!bindings || same(bindings, BY_ID.get(id)?.keys ?? [])) delete next[id];
  else next[id] = bindings;
  saveOverrides(next);
}
export const bindingsFor = (id: string, overrides = loadOverrides()): Binding[] => overrides[id] ?? BY_ID.get(id)?.keys ?? [];
export const isChanged = (id: string, overrides = loadOverrides()) => id in overrides;

function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === KEYBINDINGS_STORAGE_KEY) listener(); };
  window.addEventListener(CHANGED, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(CHANGED, listener); window.removeEventListener('storage', storage); };
}
export const useOverrides = () => useSyncExternalStore(subscribe, loadOverrides);

/** The label of a command's first shortcut that works here, for menus and tooltips. */
export function labelFor(id: string, overrides = loadOverrides()): string {
  const binding = bindingsFor(id, overrides).find(item => whenHolds(item.when, { isMac }) || canOverlap(item.when, isMac ? 'isMac' : '!isMac'));
  return binding ? shortcutLabel(binding.key) : '';
}
/** `Toggle sidebar (Ctrl+B)`, or only the text when nothing is assigned. */
export const withShortcut = (text: string, id: string, overrides = loadOverrides()) => {
  const label = labelFor(id, overrides);
  return label ? `${text} (${label})` : text;
};

export interface Extra { id: string; title: string; key: string; when?: string }
interface Rule { id: string; shortcut: Shortcut; when?: string }

/** Later rules win: defaults first, then project actions, then what the person changed. */
export function rulesFor(overrides: Overrides, extras: readonly Extra[] = []): Rule[] {
  const rule = (id: string, binding: Binding): Rule[] => {
    const shortcut = parseShortcut(binding.key);
    return shortcut ? [{ id, shortcut, when: binding.when }] : [];
  };
  return [
    ...COMMANDS.filter(command => !(command.id in overrides)).flatMap(command => command.keys.flatMap(binding => rule(command.id, binding))),
    ...extras.flatMap(extra => rule(extra.id, extra)),
    ...COMMANDS.filter(command => command.id in overrides).flatMap(command => overrides[command.id].flatMap(binding => rule(command.id, binding))),
  ];
}
/** Commands for a key press, the one that wins first. */
export function commandsFor(event: KeyPress, context: Context, rules: Rule[]): string[] {
  return rules.filter(rule => matchesShortcut(event, rule.shortcut) && whenHolds(rule.when, context)).map(rule => rule.id).reverse();
}

const expand = (text: string) => {
  const shortcut = parseShortcut(text);
  if (!shortcut) return text;
  const modifiers = new Set(shortcut.modifiers);
  if (modifiers.delete('mod')) modifiers.add(isMac ? 'meta' : 'ctrl');
  return shortcutText({ modifiers, key: shortcut.key });
};
/** Other commands that would answer to the same key in the same situation. */
export function conflicts(id: string, binding: Binding, overrides: Overrides, extras: readonly Extra[] = []): string[] {
  const wanted = expand(binding.key);
  const clash = (key: string, when?: string) => expand(key) === wanted && canOverlap(binding.when, when);
  return [
    ...COMMANDS.filter(command => command.id !== id && bindingsFor(command.id, overrides).some(item => clash(item.key, item.when))).map(command => command.title),
    ...extras.filter(extra => extra.id !== id && clash(extra.key, extra.when)).map(extra => extra.title),
  ];
}
export const commandTitle = (id: string) => BY_ID.get(id)?.title ?? id;

/** The changes as a list a person can read, edit and share. */
export function exportOverrides(overrides = loadOverrides()): string {
  const rows = Object.entries(overrides).flatMap(([command, bindings]): { command: string; key: string | null; when?: string }[] =>
    bindings.length ? bindings.map(binding => ({ command, ...binding })) : [{ command, key: null }]);
  return JSON.stringify(rows, null, 2);
}
/** Reads such a list. The first problem stops it, so nothing is lost silently. */
export function importOverrides(text: string): Overrides {
  let rows: unknown;
  try { rows = JSON.parse(text); } catch { throw new Error('This is not valid JSON.'); }
  if (!Array.isArray(rows)) throw new Error('Expected a list of shortcuts.');
  const next: Overrides = {};
  rows.forEach((row, index) => {
    const { command, key, when } = (row ?? {}) as Record<string, unknown>;
    const place = `Entry ${index + 1}`;
    if (typeof command !== 'string' || !BY_ID.has(command)) throw new Error(`${place}: there is no command “${String(command)}”.`);
    next[command] ??= [];
    if (key === null) return;
    if (typeof key !== 'string' || !parseShortcut(key)) throw new Error(`${place}: “${String(key)}” is not a shortcut.`);
    if (when !== undefined) {
      const parsed = typeof when === 'string' ? parseWhen(when) : { error: 'The condition must be text.' };
      if ('error' in parsed) throw new Error(`${place}: ${parsed.error}`);
    }
    next[command].push(...(cleanBindings([row]) ?? []));
  });
  for (const id of Object.keys(next)) if (same(next[id], BY_ID.get(id)!.keys)) delete next[id];
  return next;
}
