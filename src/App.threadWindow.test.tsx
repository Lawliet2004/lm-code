import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  thread: null as string | null, close: vi.fn(async () => {}), calls: {} as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
  windows: [] as string[], reveal: undefined as undefined | ((id: string) => void), changed: undefined as undefined | ((ids: string[]) => void),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(), open: vi.fn(), confirm: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({
  close: mocks.close, destroy: vi.fn(async () => {}), isMaximized: async () => false,
  onResized: async () => () => {}, onCloseRequested: async () => () => {}, onFocusChanged: async () => () => {},
}) }));
vi.mock('./lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => e instanceof Error ? e.message : String(e), api: mocks.calls }));
vi.mock('./lib/threadWindow', async original => {
  const real = await original<typeof import('./lib/threadWindow')>();
  return { ...real, get windowThread() { return mocks.thread; } };
});
import App from './App';

const chats = [{ id: 'one', title: 'First chat', updatedAt: 1 }, { id: 'two', title: 'Second chat', updatedAt: 2 }];
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } }));
  mocks.thread = null;
  mocks.windows = [];
  Object.assign(mocks.calls, {
    bootstrap: vi.fn(async () => ({ conversations: chats, preferences: { runtimePath: '', modelPath: '', projectorPath: '', temperature: 1, topP: 0.95, maxTokens: 100, systemPrompt: '' },
      providers: [], preferredModel: { providerId: null, modelId: '' }, rememberedTools: { sources: [], tools: [] } })),
    workspaceIndex: vi.fn(async () => ({ projects: [{ id: 'p', name: 'app', path: '/app' }], tasks: { one: { projectId: 'p' }, two: { projectId: 'p' } }, lastProjectId: 'p' })),
    getWorkspace: vi.fn(async () => ({ path: '/elsewhere' })), setWorkspace: vi.fn(async () => {}),
    messages: vi.fn(async (id: string) => [{ id: `m-${id}`, conversationId: id, role: 'user', content: `Question in ${id}`, reasoning: '', status: 'complete', createdAt: 1 }]),
    conversationTools: vi.fn(async () => ({ sources: [], tools: [], accessMode: 'ask' })), getPreset: vi.fn(async () => ({ id: 'standard' })),
    getPendingTurn: vi.fn(async () => null), listActiveRuns: vi.fn(async () => []), getSessionEvents: vi.fn(async () => []),
    contextPreflight: vi.fn(async () => ({ available: false })), compactionStatus: vi.fn(async () => ({ keepLast: 10, checkpoint: null })),
    listConnectors: vi.fn(async () => []), listSkills: vi.fn(async () => []), detectEditors: vi.fn(async () => []),
    getProviderHubSnapshot: vi.fn(async () => ({ checkedAt: 0, drivers: [], config: { defaultInstanceId: 'lmcode', instances: [], projectOverrides: {}, favorites: [] }, statuses: [] })),
    getConversationHarness: vi.fn(async () => ({ defaultHarness: 'lmcode' })),
    threadWindows: vi.fn(async () => mocks.windows),
    onThreadWindows: vi.fn(async (listener: (ids: string[]) => void) => { mocks.changed = listener; return () => {}; }),
    onRevealMessage: vi.fn(async (listener: (id: string) => void) => { mocks.reveal = listener; return () => {}; }), bookmarkedMessages: vi.fn(async () => []),
    openThreadWindow: vi.fn(async () => {}), closeThreadWindow: vi.fn(async () => {}), showInMainWindow: vi.fn(async () => {}),
  });
});

it('a thread window shows its thread and leaves the saved workspace alone', async () => {
  mocks.thread = 'one';
  render(<App />);
  expect(await screen.findByText('Question in one')).toBeInTheDocument();
  expect(screen.queryByText('Second chat')).toBeNull();
  expect(mocks.calls.setWorkspace).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: ',', ctrlKey: true });
  await waitFor(() => expect(mocks.calls.showInMainWindow).toHaveBeenCalledWith({ page: 'general' }));
  expect(mocks.close).not.toHaveBeenCalled();
});

it('the main window brings an open thread window forward and reads its queue after it closes', async () => {
  mocks.windows = ['one'];
  render(<App />);
  await waitFor(() => expect(mocks.calls.threadWindows).toHaveBeenCalled());
  await act(async () => {});
  fireEvent.click((await screen.findAllByText('First chat'))[0]);
  await waitFor(() => expect(mocks.calls.openThreadWindow).toHaveBeenCalledWith('one'));
  expect(mocks.calls.messages).not.toHaveBeenCalled();
  localStorage.setItem('lmcode:queue:one', JSON.stringify([{ content: 'left in the queue', steer: false }]));
  await act(async () => { mocks.changed?.([]); });
  fireEvent.click((await screen.findAllByText('First chat'))[0]);
  expect(await screen.findByText('Question in one')).toBeInTheDocument();
  expect(await screen.findByText(/left in the queue/)).toBeInTheDocument();
});

it('opens a bookmark in the window that shows its thread', async () => {
  const chosen = async () => {
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true });
    fireEvent.change(await screen.findByRole('combobox', { name: 'Search commands', hidden: true }), { target: { value: 'marked' } });
    fireEvent.click(await screen.findByRole('button', { name: /Marked place/, hidden: true }));
  };
  localStorage.setItem('lmcode:bookmarks:one', JSON.stringify([{ id: 'm-one', name: 'Marked place' }]));
  mocks.windows = ['one'];
  const main = render(<App />);
  await waitFor(() => expect(mocks.calls.threadWindows).toHaveBeenCalled());
  await screen.findAllByText('First chat');
  await chosen();
  await waitFor(() => expect(mocks.calls.openThreadWindow).toHaveBeenCalledWith('one', 'm-one'));
  main.unmount();

  // A thread window hands other threads to the main window, message included.
  mocks.thread = 'two';
  render(<App />);
  await screen.findByText('Question in two');
  await chosen();
  await waitFor(() => expect(mocks.calls.showInMainWindow).toHaveBeenCalledWith({ conversationId: 'one', messageId: 'm-one' }));
});

it('a thread window scrolls to the message the main window asks for', async () => {
  const page = { messages: [{ id: 'm-one', conversationId: 'one', role: 'user', content: 'Question in one', reasoning: '', status: 'complete', createdAt: 1 }], presentations: [], hasMore: false, hasNewer: false };
  // jsdom has no layout. Revealing the message needs this.
  Element.prototype.scrollIntoView ??= () => {};
  mocks.calls.transcriptPage = vi.fn(async () => page);
  mocks.thread = 'one';
  render(<App />);
  await screen.findByText('Question in one');
  await act(async () => { mocks.reveal?.('m-one'); });
  await waitFor(() => expect(mocks.calls.transcriptPage).toHaveBeenLastCalledWith('one', undefined, 'm-one'));
  delete mocks.calls.transcriptPage;
});
