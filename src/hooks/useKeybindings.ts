import { useEffect, useRef } from 'react';
import { commandsFor, isMac, loadOverrides, rulesFor, type Context, type Extra } from '../lib/keybindings';

/** Return `false` when the command does not apply now, and the next match is tried. */
type Handler = () => unknown;
export interface ShortcutAction extends Extra { run: Handler }

const handlers = new Map<string, Handler[]>();
const NONE: readonly ShortcutAction[] = [];
let state = { running: false, threadOpen: false };
let actions: readonly ShortcutAction[] = NONE;
let compiled: { overrides: unknown; actions: unknown; rules: ReturnType<typeof rulesFor> } | undefined;
let installed = 0;

/** Holding these down keeps going. Anything else runs once per press. */
const REPEATS = /^(zoom\.|thread\.(next|previous)$|panel\.(next|previous)Tab$|composer\.effort)/;
const TERMINAL = '.terminal-host';

function rules() {
  const overrides = loadOverrides();
  if (compiled?.overrides !== overrides || compiled.actions !== actions) compiled = { overrides, actions, rules: rulesFor(overrides, actions) };
  return compiled.rules;
}

const inside = (target: EventTarget | null, selector: string) => target instanceof Element && target.closest(selector) !== null;

export function readContext(target: EventTarget | null): Context {
  return {
    terminalFocus: inside(target, TERMINAL),
    editorFocus: inside(target, '.cm-editor'),
    composerFocus: inside(target, 'textarea[aria-label="Message"]'),
    textFocus: inside(target, 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .cm-editor'),
    panelFocus: inside(target, '.workspace-panel'),
    panelOpen: document.querySelector('.workspace-panel:not([hidden])') !== null,
    dialogOpen: document.querySelector('dialog[open]') !== null,
    isMac,
    ...state,
  };
}

function press(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  // A shortcut is being recorded.
  if (inside(event.target, '[data-recording-shortcut]')) return;
  for (const id of commandsFor(event, readContext(event.target), rules())) {
    const action = actions.find(item => item.id === id);
    if (event.repeat && !REPEATS.test(id)) { event.preventDefault(); return; }
    if (action ? action.run() === false : !runCommand(id)) continue;
    event.preventDefault();
    if (event.eventPhase === Event.CAPTURING_PHASE) event.stopPropagation();
    return;
  }
}
// The terminal would answer first and keep the key.
const capture = (event: KeyboardEvent) => { if (inside(event.target, TERMINAL)) press(event); };
const bubble = (event: KeyboardEvent) => { if (!inside(event.target, TERMINAL)) press(event); };

function install() {
  if (installed++ === 0) {
    window.addEventListener('keydown', capture, true);
    window.addEventListener('keydown', bubble);
  }
  return () => {
    if (--installed) return;
    window.removeEventListener('keydown', capture, true);
    window.removeEventListener('keydown', bubble);
  };
}

/** Answers commands while the component is on the page. The newest answer wins. */
export function useCommands(commands: Record<string, Handler>) {
  const latest = useRef(commands);
  latest.current = commands;
  const ids = Object.keys(commands).join('\n');
  useEffect(() => {
    if (!ids) return;
    const own = ids.split('\n').map(id => [id, () => latest.current[id]?.()] as const);
    for (const [id, run] of own) handlers.set(id, [...(handlers.get(id) ?? []), run]);
    const remove = install();
    return () => {
      remove();
      for (const [id, run] of own) handlers.set(id, (handlers.get(id) ?? []).filter(item => item !== run));
    };
  }, [ids]);
}

export function runCommand(id: string): boolean {
  for (const run of [...(handlers.get(id) ?? [])].reverse()) if (run() !== false) return true;
  return false;
}

/** What the conditions can ask about the open thread, and the project's own actions. */
export function useShortcutState(next: { running: boolean; threadOpen: boolean }, projectActions: readonly ShortcutAction[] = NONE) {
  useEffect(() => { state = { running: next.running, threadOpen: next.threadOpen }; }, [next.running, next.threadOpen]);
  useEffect(() => {
    actions = projectActions;
    return () => { actions = NONE; };
  }, [projectActions]);
}
