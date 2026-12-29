import { expect, it, vi } from 'vitest';
import { matchCommands, paletteCommands, type PaletteActions, type PaletteState } from './paletteCommands';
import { SETTINGS_REGISTRY } from '../settings/registry';

const threads = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, title: `Thread ${i}`, updatedAt: 100 - i, providerId: null, modelId: null, providerSelectionRequired: false }));
const task = { projectId: null, archived: false, pinned: false };
const actions = () => new Proxy({} as PaletteActions, {
  get: (target, name: keyof PaletteActions) => (target[name] ??= vi.fn() as never),
});
const state = (change: Partial<PaletteState> = {}): PaletteState => ({
  threads, workspace: { projects: [{ id: 'p', name: 'Tools', path: '/tools' }], tasks: {} }, projects: [], settings: SETTINGS_REGISTRY, bookmarks: [],
  activeId: 't0', scope: 'p', hasPrompt: true, hasReply: true, onChatPage: true, native: true, connectedAgent: false, managed: false, threadWindow: false,
  generating: false, anyGenerating: false, loading: false, exporting: false, busy: false, navigationBusy: false, globalBusy: false,
  planMode: false, projectHasTools: false, dark: true, projectPath: '/tools', zoom: { canZoomIn: true, canZoomOut: true, isDefaultZoom: true }, ...change,
});
const ids = (commands: { id: string }[], prefix: string) => commands.filter(item => item.id.startsWith(prefix)).map(item => item.id);

it('opens with recent threads and reaches every other one by typing', () => {
  const act = actions();
  const commands = paletteCommands(state(), act);
  expect(ids(matchCommands(commands, ''), 'conv-')).toHaveLength(15);
  expect(ids(matchCommands(commands, ''), 'reference-')).toHaveLength(0);
  const [first, second] = matchCommands(commands, 'thread 39');
  expect([first.id, second.id]).toEqual(['conv-t39', 'reference-t39']);
  first.run();
  expect(act.openThread).toHaveBeenCalledWith('t39');
});

it('leaves trash and side chats out of switching and of references', () => {
  const tasks = { t1: { ...task, archived: true, trashedAt: 5 }, t2: { ...task, sideChat: true }, t3: { ...task, archived: true, projectId: 'p' } };
  const commands = paletteCommands(state({ workspace: { ...state().workspace, tasks } }), actions());
  for (const id of ['conv-t1', 'reference-t1', 'conv-t2', 'reference-t2', 'reference-t0']) expect(ids(commands, id)).not.toContain(id);
  expect(commands.find(item => item.id === 'conv-t3')).toMatchObject({ category: 'Archived', detail: 'Tools' });
});

it('gives the first thing to fix as the reason a command is unavailable', () => {
  const reasonFor = (id: string, change: Partial<PaletteState>) => paletteCommands(state(change), actions()).find(item => item.id === id)?.disabled;
  expect(reasonFor('rename-chat', {})).toBeUndefined();
  expect(reasonFor('rename-chat', { activeId: null, busy: true })).toBe('Open a thread first');
  expect(reasonFor('rename-chat', { busy: true, generating: true })).toBe('Wait for the response to finish');
  expect(reasonFor('duplicate-chat', { hasReply: false })).toBe('This thread has no finished reply yet');
  expect(reasonFor('zoom-reset', {})).toBe('Already at 100%');
  expect(reasonFor('export-project', { scope: null })).toBe('Open a project first');
});

it('matches words in any order and ranks titles above keywords', () => {
  const command = (id: string, label: string, keywords = '') => ({ id, label, keywords, run: vi.fn() });
  const found = matchCommands([command('a', 'Open notes', 'zoom'), command('b', 'Reset zoom'), command('c', 'Zoom in')], 'zoom');
  expect(found.map(item => item.id)).toEqual(['c', 'b', 'a']);
  expect(matchCommands([command('d', 'Export project threads')], 'threads export')).toHaveLength(1);
});

it('keeps commands unique and drops what a thread window cannot do', () => {
  const commands = paletteCommands(state({ managed: true }), actions());
  expect(new Set(commands.map(item => item.id)).size).toBe(commands.length);
  const windowed = paletteCommands(state({ threadWindow: true, projects: state().workspace.projects }), actions()).map(item => item.id);
  for (const id of ['sidebar', 'voice-toggle', 'thread-window', 'project-tools', 'proj-p']) expect(windowed).not.toContain(id);
});
