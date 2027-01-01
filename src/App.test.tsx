import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, isMaximized: async () => false, onResized: async () => () => {} }) }));
import type { ActiveRunSnapshot, ChatEvent, Message, SessionEvent } from './lib/types';
import { toolOutput } from './lib/toolOutput';
import { saveDraft } from './lib/drafts';
import { draftPlace, forgetPlace, getPlace, rememberRepository, setPlace } from './lib/newThreadPlace';
import { alsoModels, setAlsoModels } from './lib/alsoModels';
import { updateScopedThreadSetting } from './lib/threadSettings';
const mocks = vi.hoisted(() => ({
  messages: vi.fn(), sendMessage: vi.fn(),
  save: vi.fn(), exportConversation: vi.fn(), bootstrap: vi.fn(),
  saveRememberedTools: vi.fn(), saveConversationTools: vi.fn(), conversationTools: vi.fn(),
  setWorkspace: vi.fn(), workspaceIndex: vi.fn(), removeProject: vi.fn(), confirm: vi.fn(),
  saveTaskMeta: vi.fn(), deleteConversation: vi.fn(), deleteConversations: vi.fn(), createConversation: vi.fn(), forkConversation: vi.fn(),
  renameConversation: vi.fn(), generateConversationTitle: vi.fn(),
  workspaceGitAction: vi.fn(), startThreadWorktree: vi.fn(), joinThreadWorktree: vi.fn(),
  editorRead: vi.fn(), workspaceSearch: vi.fn(),
  getPreset: vi.fn(), setPreset: vi.fn(),
  steerGeneration: vi.fn(), cancelGeneration: vi.fn(), resolveToolApproval: vi.fn(),
  getPendingTurn: vi.fn(), discardPendingTurn: vi.fn(),
  listActiveRuns: vi.fn(),
  onRunsChanged: vi.fn(async (_wake: () => void) => () => {}),
  getSessionEvents: vi.fn(),
  contextPreflight: vi.fn(),
  getProviderHubSnapshot: vi.fn(),
  saveProviderHubConfig: vi.fn(),
  savePreferredModel: vi.fn(),
  saveConversationModel: vi.fn(),
  getWorkspace: vi.fn(),
  getConversationHarness: vi.fn(),
  setConversationHarness: vi.fn(),
  saveExternalHarnessConfig: vi.fn(),
  detectEditors: vi.fn(),
  openInEditor: vi.fn(),
  openWorkspacePath: vi.fn(),
  conversationExcerpts: vi.fn(),
  // Set to page the transcript. Other tests read whole threads.
  paged: { read: undefined as undefined | ((id: string, before?: string, anchor?: string, after?: string) => Promise<unknown>) },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save, open: vi.fn(), confirm: mocks.confirm }));
vi.mock('./lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => e instanceof Error ? e.message : String(e), api: {
  bootstrap: mocks.bootstrap, exportConversation: mocks.exportConversation,
  compactionStatus: async () => ({ keepLast: 10, checkpoint: null }),
  saveRememberedTools: mocks.saveRememberedTools, saveConversationTools: mocks.saveConversationTools, conversationTools: mocks.conversationTools,
  setWorkspace: mocks.setWorkspace, workspaceIndex: mocks.workspaceIndex, removeProject: mocks.removeProject,
  saveTaskMeta: mocks.saveTaskMeta, deleteConversation: mocks.deleteConversation, deleteConversations: mocks.deleteConversations, createConversation: mocks.createConversation, forkConversation: mocks.forkConversation,
  renameConversation: mocks.renameConversation, generateConversationTitle: mocks.generateConversationTitle,
  workspaceGitAction: mocks.workspaceGitAction, startThreadWorktree: mocks.startThreadWorktree, joinThreadWorktree: mocks.joinThreadWorktree,
  editorRead: mocks.editorRead, workspaceSearch: mocks.workspaceSearch,
  getPreset: mocks.getPreset, setPreset: mocks.setPreset,
  steerGeneration: mocks.steerGeneration, cancelGeneration: mocks.cancelGeneration, resolveToolApproval: mocks.resolveToolApproval,
  getPendingTurn: mocks.getPendingTurn, discardPendingTurn: mocks.discardPendingTurn,
  listActiveRuns: mocks.listActiveRuns,
  onRunsChanged: mocks.onRunsChanged,
  getSessionEvents: mocks.getSessionEvents,
  listConnectors: async () => [{ id: 'example', description: 'Example service', url: '', authType: 'apiKey', connected: true, hasCredential: true, tools: [{ name: 'kept_tool', description: 'Kept for new chats', inputSchema: {} }] }],
  listSkills: async () => [], listInstalledModels: async () => [], getWorkspace: mocks.getWorkspace, hasDaytonaKey: async () => false,
  messages: mocks.messages, sendMessage: mocks.sendMessage,
  contextPreflight: mocks.contextPreflight,
  getProviderHubSnapshot: mocks.getProviderHubSnapshot,
  saveProviderHubConfig: mocks.saveProviderHubConfig,
  savePreferredModel: mocks.savePreferredModel,
  saveConversationModel: mocks.saveConversationModel,
  getConversationHarness: mocks.getConversationHarness,
  setConversationHarness: mocks.setConversationHarness,
  saveExternalHarnessConfig: mocks.saveExternalHarnessConfig,
  detectEditors: mocks.detectEditors,
  openInEditor: mocks.openInEditor,
  openWorkspacePath: mocks.openWorkspacePath,
  conversationExcerpts: mocks.conversationExcerpts,
  get transcriptPage() { return mocks.paged.read; },
} }));
const readyApi = {
  providers: [{
    id: 'fixture-api', name: 'Fixture API', apiFormat: 'openai-responses',
    baseUrl: 'https://api.example.com/v1', hasApiKey: true, verified: true, lastTestedAt: 1,
    models: [{ id: 'fixture', contextLength: 128000, maxOutputTokens: 16384, toolSupport: 'supported' }],
  }],
  preferredModel: { providerId: 'fixture-api', modelId: 'fixture' },
};
const baseBootstrap = { conversations: [{ id: 'chat', title: 'Saved chat', updatedAt: 0 }],
  preferences: { runtimePath: '', modelPath: '', projectorPath: '', temperature: 1, topP: 0.95, maxTokens: 100, systemPrompt: '' },
  providers: [], preferredModel: { providerId: null, modelId: '' } };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.paged.read = undefined;
  // Fixtures use timestamp 0, which would settle every thread as inactive.
  localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } }));
  mocks.messages.mockResolvedValue([{ id: 'message', conversationId: 'chat', role: 'user', content: 'Export this message', reasoning: '', status: 'complete', createdAt: 0 }]);
  localStorage.removeItem('lmcode-appearance');
  localStorage.removeItem('lmcode-open-sessions');
  localStorage.removeItem('lmcode-zoom');
  localStorage.removeItem('lmcode-project-mru-v1');
  // These tests read folder headings; the thread list has its own tests.
  localStorage.setItem('lmcode-project-view-v2', JSON.stringify({ 'Group By': 'Project', indicatorVersion: 2, layoutVersion: 1 }));
  localStorage.removeItem('lmcode.preferredEditor.v1');
  mocks.detectEditors.mockResolvedValue([]);
  mocks.openInEditor.mockResolvedValue(undefined);
  mocks.openWorkspacePath.mockResolvedValue(undefined);
  mocks.editorRead.mockResolvedValue({ content: 'export const ok = true;\n', sha256: 'sha-1' });
  mocks.workspaceSearch.mockResolvedValue({ results: [], truncated: false });
  mocks.cancelGeneration.mockResolvedValue(undefined);
  mocks.resolveToolApproval.mockResolvedValue(undefined);
  mocks.getPendingTurn.mockResolvedValue(null);
  mocks.listActiveRuns.mockResolvedValue([]);
  mocks.getSessionEvents.mockResolvedValue([]);
  mocks.contextPreflight.mockReset();
  mocks.contextPreflight.mockResolvedValue({ available: false });
  mocks.discardPendingTurn.mockResolvedValue(undefined);
  mocks.confirm.mockResolvedValue(true);
  mocks.renameConversation.mockResolvedValue(undefined);
  mocks.generateConversationTitle.mockResolvedValue(null);
  mocks.workspaceGitAction.mockReset();
  mocks.workspaceGitAction.mockRejectedValue(new Error('not a git repository'));
  mocks.startThreadWorktree.mockReset();
  mocks.workspaceIndex.mockResolvedValue({ projects: [], tasks: {} });
  mocks.getWorkspace.mockResolvedValue({ path: 'C:/workspace' });
  mocks.setWorkspace.mockResolvedValue(undefined);
  mocks.removeProject.mockResolvedValue({ projects: [], tasks: {} });
  mocks.saveTaskMeta.mockImplementation(async (id: string, meta: unknown) => {
    const index = await mocks.workspaceIndex();
    return { projects: index.projects, tasks: { ...index.tasks, [id]: meta } };
  });
  mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: [], tools: [] } });
  mocks.conversationTools.mockResolvedValue({ sources: [], tools: [], accessMode: 'ask' });
  mocks.saveRememberedTools.mockResolvedValue(undefined);
  mocks.saveConversationTools.mockResolvedValue(undefined);
  mocks.exportConversation.mockResolvedValue(undefined);
  mocks.getPreset.mockResolvedValue({ id: 'standard' });
  mocks.setPreset.mockResolvedValue(undefined);
  mocks.savePreferredModel.mockResolvedValue(undefined);
  mocks.saveConversationModel.mockResolvedValue(undefined);
  mocks.saveProviderHubConfig.mockImplementation(async cfg => cfg);
  mocks.getProviderHubSnapshot.mockResolvedValue({
    checkedAt: 0,
    drivers: [],
    config: { defaultInstanceId: 'lmcode', instances: [], projectOverrides: {}, favorites: [] },
    statuses: [],
  });
  mocks.getConversationHarness.mockResolvedValue({
    defaultHarness: 'lmcode',
    overrideHarness: null,
    effectiveHarness: 'lmcode',
    effectiveModel: null,
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
    overrideModel: null,
    overrideReasoningEffort: null,
    externalSessionId: null,
  });
  mocks.setConversationHarness.mockResolvedValue({
    defaultHarness: 'lmcode',
    overrideHarness: null,
    effectiveHarness: 'lmcode',
    effectiveModel: null,
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
    overrideModel: null,
    overrideReasoningEffort: null,
    externalSessionId: null,
  });
  mocks.saveExternalHarnessConfig.mockImplementation(async cfg => cfg);
});
async function openChat() {
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
  await screen.findByText('Export this message');
}

describe('recovering active responses', () => {
  it('keeps send protected and lets a failed startup check be retried immediately', async () => {
    mocks.listActiveRuns.mockRejectedValueOnce(new Error('Unavailable'));
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    expect(await screen.findByText(/Could not check running responses/)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('Opening thread…')).toBeNull());
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    // Unrelated actions such as opening Settings remain available while Send stays protected.
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(await screen.findByRole('heading', { name: 'General' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(screen.queryByText(/Could not check running responses/)).toBeNull());
    expect(mocks.listActiveRuns).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('waits for the initial active-run check before allowing a new send', async () => {
    let finishCheck!: (runs: ActiveRunSnapshot[]) => void;
    mocks.listActiveRuns.mockImplementationOnce(() => new Promise(resolve => { finishCheck = resolve; }));
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    expect(await screen.findByText('Opening thread…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await act(async () => finishCheck([{ conversationId: 'chat', instanceId: 'existing', phase: 'running', cancellationRequested: false,
      state: 'generating', activity: 'Working', approvals: [] }]));
    expect(await screen.findByRole('button', { name: 'Stop response' })).toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps independently recovered conversations and their Stop actions separate', async () => {
    let snapshots: ActiveRunSnapshot[] = [
      { conversationId: 'chat', instanceId: 'run-a', phase: 'queued', cancellationRequested: false, state: 'queued', activity: 'Waiting for a slot', approvals: [] },
      { conversationId: 'other', instanceId: 'run-b', phase: 'running', cancellationRequested: false, state: 'generating', activity: 'Working', approvals: [] },
    ];
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, conversations: [...baseBootstrap.conversations, { id: 'other', title: 'Other chat', updatedAt: 0 }] });
    mocks.listActiveRuns.mockImplementation(async () => snapshots);
    mocks.messages.mockImplementation(async (id: string) => [{ id: `${id}-user`, conversationId: id, role: 'user', content: `${id} message`, reasoning: '', status: 'complete', createdAt: 0 }]);
    render(<App />);
    expect(await screen.findByText('Waiting for a slot')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Saved chat' }));
    await screen.findByText('chat message');
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('chat');
    expect(mocks.cancelGeneration).not.toHaveBeenCalledWith('other');
    snapshots = snapshots.filter(run => run.conversationId === 'other');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop response' })).not.toBeInTheDocument(), { timeout: 2500 });
    await userEvent.click(screen.getByRole('button', { name: 'Other chat' }));
    await screen.findByText('other message');
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument();
  });

  it('restores a pending approval, supports Stop, and shows the saved final response', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
    try {
    let snapshots: ActiveRunSnapshot[] = [{ conversationId: 'chat', instanceId: 'run-1', phase: 'running', cancellationRequested: false,
      state: 'awaiting_approval', activity: 'Waiting for approval', approvals: [{ id: 'approval-1', connector: 'Workspace', name: 'write_file', arguments: { path: 'app.tsx' } }] }];
    let saved: Message[] = [{ id: 'message', conversationId: 'chat', role: 'user', content: 'Export this message', reasoning: '', status: 'complete', createdAt: 0 },
      { id: 'response', conversationId: 'chat', role: 'assistant', content: 'Partial response', reasoning: '', status: 'streaming', createdAt: 1 }];
    mocks.listActiveRuns.mockImplementation(async () => snapshots);
    mocks.messages.mockImplementation(async () => saved);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    expect(await screen.findByRole('dialog', { name: 'Write app.tsx?' })).toBeInTheDocument();
    expect(await screen.findByText('Input needed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(mocks.resolveToolApproval).toHaveBeenCalledWith('approval-1', true);
    snapshots = [{ ...snapshots[0], state: 'generating', approvals: [] }];
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Write app.tsx?' })).not.toBeInTheDocument(), { timeout: 2500 });
    expect(await screen.findByText('Partial response')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('chat');
    saved = [saved[0], { ...saved[1], content: 'Final saved response', status: 'complete' }];
    snapshots = [];
    expect(await screen.findByText('Final saved response', {}, { timeout: 2500 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop response' })).not.toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original);
      else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    }
  });
});
describe('brand home navigation', () => {
  it('returns from a saved conversation to home without requiring a project', async () => {
    await openChat();
    const home = screen.getByRole('button', { name: 'LM Code home' });
    expect(home).not.toHaveAttribute('aria-expanded');
    expect(home.querySelector('.lucide-chevron-down')).toBeNull();
    await userEvent.click(home);
    expect(screen.queryByText('Export this message')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeVisible();
    expect(screen.queryByText('Add a project folder first, then start a chat.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Saved chat' }));
    expect(await screen.findByText('Export this message')).toBeInTheDocument();
  });
});
describe('workspace panel chrome', () => {
  it('shares the full canvas height with chat and integrates panel and window controls into column headers', async () => {
    await openChat();
    const message = screen.getByRole('textbox', { name: 'Message' });
    const conversation = message.closest('.workspace-conversation')!;
    const conversationHeader = screen.getByLabelText('Thread toolbar');
    expect(document.querySelector('.app-menubar')).toBeNull();
    expect(conversation.querySelector('.workspace-header')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Toggle workspace panel' });
    const detailsToggle = screen.getByRole('button', { name: 'Toggle thread details' });
    expect(conversationHeader).toContainElement(detailsToggle);
    expect(conversationHeader).toContainElement(toggle);
    expect(conversationHeader).toContainElement(screen.getByRole('button', { name: 'Minimize window' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.type(message, 'Keep my draft');
    await userEvent.click(toggle);
    const panel = screen.getByRole('complementary', { name: 'Workspace inspector' });
    const panelHeader = panel.querySelector('.workspace-tabs') as HTMLElement;
    expect(conversation.parentElement).toHaveClass('workspace-split');
    expect(panel.parentElement?.parentElement).toBe(conversation.parentElement);
    expect(screen.queryByRole('button', { name: 'Review changes' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Expand panel' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Toggle terminal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open terminal in panel' })).not.toBeInTheDocument();
    const panelToggle = within(panelHeader).getByRole('button', { name: 'Toggle workspace panel' });
    expect(conversationHeader).toContainElement(detailsToggle);
    expect(conversationHeader).not.toContainElement(panelToggle);
    expect(panelHeader).toContainElement(panelToggle);
    expect(panelHeader).toContainElement(screen.getByRole('button', { name: 'Minimize window' }));
    expect(within(panelHeader).queryByRole('button', { name: 'Dock panel to right' })).not.toBeInTheDocument();
    expect(within(panelHeader).queryByRole('button', { name: 'Close workspace panel' })).not.toBeInTheDocument();
    expect(panelToggle).toBeVisible();
    expect(panelToggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(panelHeader).getByRole('button', { name: 'Dock panel to bottom' }));
    expect(within(conversationHeader).getByRole('button', { name: 'Toggle workspace panel' })).toHaveAttribute('aria-expanded', 'true');
    expect(conversationHeader).toContainElement(screen.getByRole('button', { name: 'Minimize window' }));
    expect(within(panelHeader).getByRole('button', { name: 'Dock panel to right' })).toBeInTheDocument();
    expect(within(panelHeader).getByRole('button', { name: 'Close workspace panel' })).toBeInTheDocument();
    await userEvent.click(within(panelHeader).getByRole('button', { name: 'Dock panel to right' }));
    expect(within(panelHeader).getByRole('button', { name: 'Toggle workspace panel' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(panelHeader).getByRole('button', { name: 'Toggle workspace panel' }));
    expect(screen.queryByRole('complementary', { name: 'Workspace inspector' })).not.toBeInTheDocument();
    const closedToggle = within(conversationHeader).getByRole('button', { name: 'Toggle workspace panel' });
    expect(closedToggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(closedToggle);
    expect(screen.getByRole('complementary', { name: 'Workspace inspector' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Close inspector' })).not.toBeInTheDocument();
    await userEvent.click(within(panelHeader).getByRole('button', { name: 'Toggle workspace panel' }));
    const finalToggle = within(conversationHeader).getByRole('button', { name: 'Toggle workspace panel' });
    expect(finalToggle).toBeVisible();
    expect(finalToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Review changes' })).not.toBeInTheDocument();
    expect(message).toHaveValue('Keep my draft');
  });
});
describe('desktop conversation export', () => {
  async function runPaletteCommand(label: string) {
    const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } });
    try {
      fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true });
      const search = await screen.findByRole('combobox', { name: 'Search commands' });
      fireEvent.change(search, { target: { value: label } });
      await userEvent.click(await screen.findByRole('button', { name: new RegExp(label) }));
    } finally {
      if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  }
  it('saves to the chosen native path and reports completion', async () => {
    mocks.save.mockResolvedValue('C:/exports/chat.json');
    await openChat();
    await runPaletteCommand('Save a copy…');
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.arrayContaining([expect.objectContaining({ extensions: ['json'] })]) }));
    expect(mocks.exportConversation).toHaveBeenCalledWith('chat', 'C:/exports/chat.json');
    expect(await screen.findByRole('status')).toHaveTextContent('Saved thread to C:/exports/chat.json');
  });
  it('does not write a file when the save dialog is cancelled', async () => {
    mocks.save.mockResolvedValue(null);
    await openChat();
    await runPaletteCommand('Save a copy…');
    expect(mocks.exportConversation).not.toHaveBeenCalled();
    expect(screen.queryByText(/Saved thread to/)).not.toBeInTheDocument();
  });
  it('shows write errors without claiming success', async () => {
    mocks.save.mockResolvedValue('C:/exports/chat.md');
    mocks.exportConversation.mockRejectedValue(new Error('The disk is full.'));
    await openChat();
    await runPaletteCommand('Save a copy…');
    expect(await screen.findByRole('alert')).toHaveTextContent('The disk is full.');
    expect(screen.queryByText(/Saved thread to/)).not.toBeInTheDocument();
  });
});
describe('conversation permission modes', () => {
  it('shows full access clearly and carries it into a new conversation', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    const mode = screen.getByRole('combobox', { name: 'Permission mode' });
    expect(mode).toHaveValue('fullAccess');
    await userEvent.selectOptions(mode, 'ask');
    expect(mode).toHaveValue('ask');
    await userEvent.selectOptions(mode, 'fullAccess');
    expect(mode).toHaveValue('fullAccess');
    expect(screen.getByText('Selected tools run automatically unless their settings require approval.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    const nextMode = await screen.findByRole('combobox', { name: 'Permission mode' });
    expect(nextMode).toHaveValue('fullAccess');
    await userEvent.selectOptions(nextMode, 'autoApprove');
    expect(screen.getByText('Workspace reads run automatically. Other actions ask.')).toBeInTheDocument();
  });
  it.each(['ask', 'autoApprove', 'fullAccess'])('restores saved %s permission mode after restarting', async accessMode => {
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: [], tools: [], accessMode } });
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Permission mode' })).toHaveValue(accessMode));
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
  });
  it('persists permission-only changes and an explicit return to asking', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    for (const accessMode of ['fullAccess', 'autoApprove', 'ask']) {
      const currentMode = await screen.findByRole('combobox', { name: 'Permission mode' });
      await userEvent.selectOptions(currentMode, accessMode);
      await waitFor(() => expect(mocks.saveRememberedTools).toHaveBeenLastCalledWith({ sources: [], tools: [], accessMode }));
      await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
      expect(await screen.findByRole('combobox', { name: 'Permission mode' })).toHaveValue(accessMode);
    }
  });
  it('adapts composer permission modes to the active coding agent (Antigravity 4 modes) and preserves model/effort overrides', async () => {
    mocks.savePreferredModel.mockResolvedValue(undefined);
  mocks.saveConversationModel.mockResolvedValue(undefined);
  mocks.saveProviderHubConfig.mockImplementation(async cfg => cfg);
  mocks.getProviderHubSnapshot.mockResolvedValue({
      checkedAt: Date.now(),
      drivers: [],
      config: {
        defaultInstanceId: 'antigravity',
        projectOverrides: {},
        favorites: [],
        instances: [
          {
            id: 'antigravity',
            driver: 'antigravity',
            displayName: 'Antigravity',
            enabled: true,
            binaryPath: 'agy',
            homePath: '',
            shadowHomePath: '',
            launchArgs: [],
            env: [],
            model: 'gemini-4-hydrogen',
            reasoningEffort: 'xhigh',
            approvalMode: 'default',
            customModels: [],
            hiddenModels: [],
          },
        ],
      },
      statuses: [
        {
          instanceId: 'antigravity',
          driver: 'antigravity',
          displayName: 'Antigravity',
          enabled: true,
          isDefault: true,
          installed: true,
          resolvedPath: '/usr/local/bin/agy',
          version: '1.5.24',
          protocol: 'ACP',
          safetyNote: 'Official agy CLI.',
          auth: { status: 'authenticated', email: null, planLabel: 'Google', method: 'google', hint: 'Google' },
          models: [
            {
              id: 'gemini-4-hydrogen',
              name: 'Gemini 4 Hydrogen',
              description: '',
              isDefault: true,
              isCustom: false,
              hidden: false,
              supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
              defaultEffort: 'high',
            },
          ],
          supportedModes: ['default', 'accept-edits', 'auto', 'plan'],
          checkedAt: Date.now(),
          error: null,
          connected: true,
        },
      ],
    });
    mocks.getConversationHarness.mockResolvedValue({
      defaultHarness: 'antigravity',
      overrideHarness: 'antigravity',
      effectiveHarness: 'antigravity',
      effectiveModel: 'gemini-4-hydrogen',
      effectiveReasoningEffort: 'xhigh',
      effectiveApprovalMode: 'default',
      overrideModel: 'gemini-4-hydrogen',
      overrideReasoningEffort: 'xhigh',
      externalSessionId: null,
    });
    mocks.setConversationHarness.mockResolvedValue({
      defaultHarness: 'antigravity',
      overrideHarness: 'antigravity',
      effectiveHarness: 'antigravity',
      effectiveModel: 'gemini-4-hydrogen',
      effectiveReasoningEffort: 'xhigh',
      effectiveApprovalMode: 'turbo',
      overrideModel: 'gemini-4-hydrogen',
      overrideReasoningEffort: 'xhigh',
      externalSessionId: null,
    });

    await openChat();
    const trigger = await screen.findByRole('button', { name: 'Permission mode: Request Review' });
    await userEvent.click(trigger);

    expect(screen.getByRole('button', { name: 'Request Review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Auto' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turbo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Plan' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Turbo' }));
    await waitFor(() =>
      expect(mocks.setConversationHarness).toHaveBeenCalledWith('chat', 'antigravity', {
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'xhigh',
        approvalMode: 'turbo',
      }),
    );
    await waitFor(() =>
      expect(mocks.saveProviderHubConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          instances: expect.arrayContaining([
            expect.objectContaining({ id: 'antigravity', approvalMode: 'turbo' }),
          ]),
        }),
      ),
    );
    expect(await screen.findByRole('button', { name: 'Permission mode: Turbo' })).toBeInTheDocument();
  });
});

async function openSettingsSection(section: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  await userEvent.click(screen.getByRole('button', { name: `Settings: ${section}` }));
}

describe('remembered tool selection', () => {
  it.each([['minimal', /^Minimal/], ['creator', /^Creator/]] as const)('saves the advanced %s profile for a conversation and restores it after remount', async (id, name) => {
    const first = render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    await screen.findByText('Export this message');
    await openSettingsSection('Tools & permissions');
    await userEvent.click(await screen.findByRole('combobox', { name: 'Toolset' }));
    await userEvent.click(screen.getByRole('option', { name }));
    expect(mocks.setPreset).toHaveBeenCalledExactlyOnceWith('chat', id);
    first.unmount();
    mocks.getPreset.mockResolvedValue({ id });
    await openChat();
    await openSettingsSection('Tools & permissions');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Toolset' })).toHaveTextContent(name));
  });
  it('restores non-workspace remembered selections for an unscoped new chat at startup', async () => {
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: ['__workspace'], tools: [{ connectorId: 'example', toolName: 'kept_tool' }] } });
    render(<App />);
    await openSettingsSection('Tools & permissions');
    const workspace = await screen.findByRole('switch', { name: 'Files in the project' });
    await waitFor(() => expect(workspace).not.toBeChecked());
    expect(screen.getByText('Tools · 1 connector tool')).toBeInTheDocument();
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
  });
  it('saves a change in a fresh chat immediately as the remembered selection', async () => {
    render(<App />);
    await openSettingsSection('Tools & permissions');
    const workspace = await screen.findByRole('switch', { name: 'Files in the project' });
    await waitFor(() => expect(workspace).toBeEnabled());
    await userEvent.click(workspace);
    await waitFor(() => expect(mocks.saveRememberedTools).toHaveBeenCalledWith({ sources: ['__workspace'], tools: [], accessMode: 'fullAccess' }));
    expect(screen.getByText('Tools · 1 source')).toBeInTheDocument();
    // No conversation exists before the first message, so nothing is written per conversation.
    expect(mocks.saveConversationTools).not.toHaveBeenCalled();
  });
  it('reports a failed save without claiming the choice was applied', async () => {
    mocks.saveRememberedTools.mockRejectedValue(new Error('The disk is full.'));
    render(<App />);
    await openSettingsSection('Tools & permissions');
    const workspace = await screen.findByRole('switch', { name: 'Files in the project' });
    await waitFor(() => expect(workspace).toBeEnabled());
    await userEvent.click(workspace);
    expect(await screen.findByRole('alert')).toHaveTextContent('Your tool selection was not saved: The disk is full.');
    expect(workspace).not.toBeChecked();
    expect(screen.getByText('Tools · No sources selected')).toBeInTheDocument();
  });
  it('a new conversation inherits the remembered selection without writing it again', async () => {
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: [], tools: [{ connectorId: 'example', toolName: 'kept_tool' }] } });
    render(<App />);
    await openSettingsSection('Tools & permissions');
    await screen.findByText('Tools · 1 connector tool');
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await openSettingsSection('Tools & permissions');
    expect(await screen.findByText('Tools · 1 connector tool')).toBeInTheDocument();
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
  });
  it('leaves workspace-only tools off for an unscoped new conversation', async () => {
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: ['__workspace', '__execution'], tools: [] } });
    render(<App />);
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeVisible();
    await openSettingsSection('Tools & permissions');
    expect(await screen.findByRole('switch', { name: 'Files in the project' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Commands and code' })).not.toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await openSettingsSection('Tools & permissions');
    expect(await screen.findByRole('switch', { name: 'Files in the project' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Commands and code' })).not.toBeChecked();
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
  });
  it('existing conversations keep their own selections and leave the remembered one alone', async () => {
    mocks.workspaceIndex.mockResolvedValue({
      projects: [{ id: 'proj-1', name: 'Web Engine', path: 'C:/web-engine' }],
      tasks: {},
    });
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, rememberedTools: { sources: [], tools: [{ connectorId: 'example', toolName: 'kept_tool' }] } });
    mocks.conversationTools.mockResolvedValue({ sources: ['__workspace'], tools: [], accessMode: 'ask' });
    render(<App />);
    await openSettingsSection('Tools & permissions');
    await screen.findByText('Tools · 1 connector tool');
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Saved chat' }));
    await openSettingsSection('Tools & permissions');
    const workspace = await screen.findByRole('switch', { name: 'Files in the project' });
    await waitFor(() => expect(workspace).toBeChecked());
    expect(screen.getByText('Tools · 1 source')).toBeInTheDocument();
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
    // Opening another chat never changes the future-chat default; a scoped
    // new chat turns workspace files and execution on automatically.
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await openSettingsSection('Tools & permissions');
    expect(await screen.findByText('Tools · 2 sources · 1 connector tool')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Files in the project' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Commands and code' })).toBeChecked();
    expect(mocks.saveRememberedTools).not.toHaveBeenCalled();
  });
  it('changing tools in a saved conversation updates it and the remembered selection', async () => {
    mocks.conversationTools.mockResolvedValue({ sources: ['__workspace'], tools: [], accessMode: 'ask' });
    render(<App />);
    await openSettingsSection('Tools & permissions');
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    await openSettingsSection('Tools & permissions');
    await screen.findByText('Tools · 1 source');
    await userEvent.click(screen.getByRole('switch', { name: 'Files in the project' }));
    await waitFor(() => expect(mocks.saveConversationTools).toHaveBeenCalledWith('chat', { sources: [], tools: [], accessMode: 'ask' }));
    expect(mocks.saveRememberedTools).toHaveBeenCalledWith({ sources: [], tools: [], accessMode: 'ask' });
    expect(screen.getByText('Tools · No sources selected')).toBeInTheDocument();
  });
});

describe('tools navigation', () => {
  function readyToSend() {
    mocks.bootstrap.mockResolvedValue({
      ...baseBootstrap,
      ...readyApi,
      rememberedTools: { sources: [], tools: [] },
    });
    mocks.sendMessage.mockResolvedValue(undefined);
  }

  async function sendMessage(text: string) {
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: text } });
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
  }

  it('replaces the new-conversation placeholder with an AI-generated title', async () => {
    readyToSend();
    const created = { id: 'generated-title-chat', title: 'New conversation', updatedAt: 0 };
    mocks.createConversation.mockResolvedValue(created);
    mocks.bootstrap.mockImplementation(async () => ({
      ...baseBootstrap,
      ...readyApi,
      rememberedTools: { sources: [], tools: [] },
      conversations: [created, ...baseBootstrap.conversations],
    }));
    mocks.generateConversationTitle.mockImplementation(async () => {
      created.title = 'Fix sidebar title generation';
      return created.title;
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'New thread' }));
    await sendMessage('Repair the sidebar so AI writes concise conversation titles');
    await waitFor(() => expect(mocks.generateConversationTitle).toHaveBeenCalledWith(
      'generated-title-chat',
      'New conversation',
      { maxLength: 60, instructions: '', model: undefined },
    ));
    expect(await screen.findByRole('button', { name: 'Fix sidebar title generation' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Repair the sidebar so AI writes concise conversation titles' })).not.toBeInTheDocument();
  });

  it('follows the title settings, and leaves the title alone when naming is off', async () => {
    readyToSend();
    const created = { id: 'named-chat', title: 'New conversation', updatedAt: 0 };
    mocks.createConversation.mockResolvedValue(created);
    updateScopedThreadSetting(null, 'maxTitleLength', 32);
    updateScopedThreadSetting(null, 'titleInstructions', 'Use sentence case.');
    updateScopedThreadSetting(null, 'textGenerationModel', { instanceId: 'lmcode', providerId: 'small', modelId: 'quick' });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'New thread' }));
    await sendMessage('Name this one');
    await waitFor(() => expect(mocks.generateConversationTitle).toHaveBeenCalledWith('named-chat', 'New conversation',
      { maxLength: 32, instructions: 'Use sentence case.', model: { providerId: 'small', modelId: 'quick' } }));
    mocks.generateConversationTitle.mockClear();
    updateScopedThreadSetting(null, 'autoGenerateTitles', false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop response' })).toBeNull());
    await userEvent.click(await screen.findByRole('button', { name: 'New thread' }));
    mocks.createConversation.mockResolvedValue({ ...created, id: 'unnamed-chat' });
    await sendMessage('Do not name this one');
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    expect(mocks.generateConversationTitle).not.toHaveBeenCalled();
  });

  describe('a new thread in a worktree', () => {
    const project = { id: 'proj-a', name: 'Website', path: '/website' };
    const made = (id: string) => ({ path: '/trees/fix', folder: '/trees/fix', branch: 'lmcode/fix', base: 'main', warning: null,
      workspace: { projects: [project], tasks: { [id]: { projectId: 'proj-a', archived: false, pinned: false, workspacePath: '/trees/fix' } } } });
    beforeEach(() => {
      readyToSend();
      mocks.workspaceIndex.mockResolvedValue({ projects: [project], tasks: {} });
      mocks.workspaceGitAction.mockImplementation(async () => ({ repository: true, branch: 'main', branches: ['main', 'next'] }));
      mocks.createConversation.mockResolvedValue({ id: 'tree-chat', title: 'New conversation', updatedAt: 0 });
      mocks.messages.mockResolvedValue([]);
      forgetPlace(draftPlace('proj-a'), 'tree-chat');
    });
    const begin = async () => {
      render(<App />);
      await userEvent.click(await screen.findByRole('button', { name: 'New thread in Website' }));
      return screen.findByRole('combobox', { name: 'Where this thread works' });
    };

    it('makes it before the message goes out, from the chosen branch', async () => {
      const order: string[] = [];
      mocks.startThreadWorktree.mockImplementation(async (id: string) => { order.push('worktree'); return made(id); });
      const sent = mocks.sendMessage.getMockImplementation();
      mocks.sendMessage.mockImplementation(async (...args: unknown[]) => { order.push('message'); return sent?.(...args); });
      await userEvent.click(await begin());
      await userEvent.click(screen.getByRole('option', { name: /New worktree/ }));
      await userEvent.click(screen.getByRole('combobox', { name: 'Start the worktree from' }));
      await userEvent.click(screen.getByRole('option', { name: 'next' }));
      await sendMessage('Fix the footer');
      await waitFor(() => expect(order).toEqual(['worktree', 'message']));
      expect(mocks.startThreadWorktree).toHaveBeenCalledWith('tree-chat', { message: 'Fix the footer', base: 'next', setup: undefined });
      expect(getPlace('tree-chat')).toBeUndefined();
    });

    it('returns the message and keeps the choice when the worktree cannot be made', async () => {
      mocks.startThreadWorktree.mockRejectedValueOnce(new Error('Git could not create the worktree: disk full')).mockImplementation(async (id: string) => made(id));
      updateScopedThreadSetting('proj-a', 'newThreadWorkspace', 'worktree');
      expect(await begin()).toHaveTextContent('New worktree');
      await sendMessage('Fix the footer');
      expect((await screen.findAllByText(/disk full/)).length).toBeGreaterThan(0);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Fix the footer'));
      expect(await screen.findByRole('combobox', { name: 'Where this thread works' })).toHaveTextContent('New worktree');
      await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
      expect(mocks.startThreadWorktree).toHaveBeenCalledTimes(2);
      expect(mocks.createConversation).toHaveBeenCalledTimes(1);
    });

    it('waits for an answer when the project asks each time', async () => {
      updateScopedThreadSetting('proj-a', 'newThreadWorkspace', 'ask');
      const where = await begin();
      expect(where).toHaveTextContent('Choose where to work');
      await sendMessage('Fix the footer');
      expect((await screen.findAllByText(/Choose below where this thread works/)).length).toBeGreaterThan(0);
      expect(mocks.createConversation).not.toHaveBeenCalled();
      await userEvent.click(where);
      await userEvent.click(screen.getByRole('option', { name: /Current checkout/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
      expect(mocks.startThreadWorktree).not.toHaveBeenCalled();
    });

    it('works in the worktree of another thread when asked to, once', async () => {
      mocks.joinThreadWorktree.mockImplementation(async (id: string) => made(id).workspace);
      await begin();
      act(() => setPlace(draftPlace('proj-a'), { mode: 'worktree', join: { thread: 'first', branch: 'lmcode/fix' } }));
      expect(screen.getByRole('combobox', { name: 'Where this thread works' })).toHaveTextContent('lmcode/fix');
      expect(screen.queryByRole('combobox', { name: 'Start the worktree from' })).toBeNull();
      await sendMessage('And the header');
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
      expect(mocks.joinThreadWorktree).toHaveBeenCalledWith('tree-chat', 'first');
      expect(mocks.startThreadWorktree).not.toHaveBeenCalled();
      act(() => setPlace(draftPlace('proj-a'), { mode: 'worktree', join: { thread: 'first', branch: 'lmcode/fix' } }));
      await userEvent.click(screen.getByRole('button', { name: 'New thread in Website' }));
      expect(await screen.findByRole('combobox', { name: 'Where this thread works' })).toHaveTextContent('Current checkout');
    });

    it('sends the first message to the other models too', async () => {
      let thread = 0;
      mocks.createConversation.mockImplementation(async () => ({ id: `tree-${++thread}`, title: 'New conversation', updatedAt: 0 }));
      mocks.startThreadWorktree.mockImplementation(async (id: string) => made(id));
      mocks.renameConversation.mockResolvedValue(undefined);
      await begin();
      act(() => { setPlace(draftPlace('proj-a'), { mode: 'worktree' }); setAlsoModels([{ instanceId: 'codex', modelId: 'gpt', label: 'GPT' }]); });
      await sendMessage('Fix the footer');
      await waitFor(() => expect(mocks.sendMessage.mock.calls.map((call: unknown[]) => [call[0], call[1]]).sort()).toEqual([['tree-1', 'Fix the footer'], ['tree-2', 'Fix the footer']]));
      expect(mocks.renameConversation).toHaveBeenCalledWith('tree-2', 'Fix the footer · GPT');
      expect(alsoModels()).toEqual([]);
    });

    it('uses the folder itself when it has no repository', async () => {
      mocks.workspaceGitAction.mockRejectedValue(new Error('not a git repository'));
      rememberRepository('/website', false);
      updateScopedThreadSetting('proj-a', 'newThreadWorkspace', 'worktree');
      render(<App />);
      await userEvent.click(await screen.findByRole('button', { name: 'New thread in Website' }));
      await sendMessage('Fix the footer');
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
      expect(mocks.startThreadWorktree).not.toHaveBeenCalled();
    });
  });

  it('keeps a manual rename when the AI title arrives afterwards', async () => {
    readyToSend();
    const created = { id: 'manual-title-chat', title: 'New conversation', updatedAt: 0 };
    mocks.createConversation.mockResolvedValue(created);
    mocks.bootstrap.mockImplementation(async () => ({
      ...baseBootstrap,
      ...readyApi,
      rememberedTools: { sources: [], tools: [] },
      conversations: [created, ...baseBootstrap.conversations],
    }));
    let finishTitle!: (title: string | null) => void;
    mocks.generateConversationTitle.mockReturnValue(new Promise<string | null>(resolve => { finishTitle = resolve; }));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'New thread' }));
    await sendMessage('Investigate a race between generated and manual titles');
    await waitFor(() => expect(mocks.generateConversationTitle).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: 'Options for New thread' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename New thread' }));
    const editor = await screen.findByLabelText('Rename New thread');
    await userEvent.clear(editor);
    await userEvent.type(editor, 'My chosen title');
    await userEvent.click(screen.getByRole('button', { name: 'Save title' }));
    expect(await screen.findByRole('button', { name: 'My chosen title' })).toBeInTheDocument();
    await act(async () => { finishTitle('AI title that must not win'); });
    expect(screen.getByRole('button', { name: 'My chosen title' })).toBeInTheDocument();
    expect(mocks.renameConversation).toHaveBeenCalledTimes(1);
    expect(mocks.renameConversation).toHaveBeenCalledWith('manual-title-chat', 'My chosen title');
  });

  it('replaces a legacy prompt-prefix title with an AI-generated title when selecting a previous conversation', async () => {
    const prompt = 'Explain how the left sidebar folder reveal and hover card work in detail';
    const legacyTitle = prompt.slice(0, 64);
    const legacyChat = { id: 'legacy-chat', title: legacyTitle, updatedAt: 100 };
    mocks.bootstrap.mockResolvedValue({
      ...baseBootstrap,
      conversations: [legacyChat, ...baseBootstrap.conversations],
    });
    mocks.messages.mockImplementation(async (id: string) => id === 'legacy-chat'
      ? [
          { id: 'u1', conversationId: 'legacy-chat', role: 'user', content: prompt, reasoning: '', status: 'complete', createdAt: 1 },
          { id: 'a1', conversationId: 'legacy-chat', role: 'assistant', content: 'Here is how it works.', reasoning: '', status: 'complete', createdAt: 2 },
        ]
      : []);
    mocks.generateConversationTitle.mockResolvedValue('Sidebar folder and hover design');

    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: legacyTitle }));

    await waitFor(() => expect(mocks.generateConversationTitle).toHaveBeenCalledWith(
      'legacy-chat',
      legacyTitle,
      expect.anything(),
    ));
    expect(await screen.findByRole('button', { name: 'Sidebar folder and hover design' })).toBeInTheDocument();
  });

  it('keeps setup out of chat and preserves the draft when returning from Tools', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    const input = screen.getByRole('textbox', { name: 'Message' });
    await userEvent.type(input, 'Keep my draft');
    expect(screen.queryByRole('switch', { name: 'Files in the project' })).not.toBeInTheDocument();
    await openSettingsSection('Tools & permissions');
    expect(await screen.findByRole('heading', { name: 'Tools and permissions' })).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Files in the project' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back to thread' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep my draft');
  });
});

describe('project folders and scoping', () => {
  it('clears the unsent draft and its context preview when opening another new chat', async () => {
    saveDraft(null, 'Unsent question from the first new chat');
    const projects = [
      { id: 'first', name: 'First project', path: 'C:/first' },
      { id: 'second', name: 'Second project', path: 'C:/second' },
    ];
    mocks.workspaceIndex.mockResolvedValue({ projects, tasks: {} });
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi });
    let finishOldPreview!: (result: unknown) => void;
    mocks.contextPreflight.mockImplementationOnce(() => new Promise(resolve => { finishOldPreview = resolve; }));
    render(<App />);
    const newChat = await screen.findByRole('button', { name: 'New thread in Second project' });
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Unsent question from the first new chat');
    await waitFor(() => expect(finishOldPreview).toBeTypeOf('function'));
    await userEvent.click(newChat);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(''));
    await act(async () => finishOldPreview({ available: true, breakdown: { overflow: 'The previous draft is too long' } }));
    expect(screen.queryByText('The previous draft is too long')).not.toBeInTheDocument();

    mocks.contextPreflight.mockResolvedValue({ available: true, breakdown: {
      total: 100, instructions: 40, tools: 50, history: 0, draft: 10,
      responseReserve: 512, contextLength: 8192, exact: true, fits: true,
    } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'A fresh question' } });
    await screen.findByRole('button', { name: 'Draft context details' });
    expect(mocks.contextPreflight.mock.lastCall?.[0]).toBeNull();
    expect(mocks.contextPreflight.mock.lastCall?.[1]).toBe('A fresh question');
    expect(mocks.contextPreflight.mock.lastCall?.[8]).toBe('second');
    const breakdown = screen.getByLabelText('Draft token breakdown');
    expect(breakdown).toHaveTextContent(/Thread history0/);
    expect(breakdown).toHaveTextContent(/Tool definitions50/);
    saveDraft(null, '');
  });

  it('starts a new chat scoped to a chosen project folder', async () => {
    mocks.workspaceIndex.mockResolvedValue({
      projects: [{ id: 'proj-1', name: 'Web Engine', path: 'C:/web-engine' }],
      tasks: {},
    });
    render(<App />);
    const newChatInFolder = await screen.findByRole('button', { name: 'New thread in Web Engine' });
    await userEvent.click(newChatInFolder);

    expect(mocks.setWorkspace).toHaveBeenCalledWith('C:/web-engine');
    expect(document.querySelector('.composer-meta-name')).toHaveTextContent('Web Engine');
  });

  it('deletes a folder from the project section and resets active project', async () => {
    mocks.workspaceIndex.mockResolvedValue({
      projects: [{ id: 'proj-1', name: 'Web Engine', path: 'C:/web-engine' }],
      tasks: {},
    });
    mocks.removeProject.mockResolvedValue({
      projects: [],
      tasks: {},
    });
    render(<App />);
    const optionsBtn = await screen.findByRole('button', { name: 'Options for Web Engine' });
    await userEvent.click(optionsBtn);

    const deleteBtn = await screen.findByRole('menuitem', { name: 'Delete folder Web Engine' });
    await userEvent.click(deleteBtn);

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Remove "Web Engine" from the project section?'),
      expect.objectContaining({ title: 'Remove project folder?', kind: 'warning' })
    );
    await waitFor(() => expect(mocks.removeProject).toHaveBeenCalledWith('proj-1'));
  });

  it('keeps the entire project when deleting its chats fails', async () => {
    const conversations = [
      { id: 'first', title: 'First chat', updatedAt: 0 },
      { id: 'second', title: 'Second chat', updatedAt: 0 },
    ];
    localStorage.setItem('lmcode-open-sessions', JSON.stringify(['first', 'second']));
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, conversations, rememberedTools: { sources: [], tools: [] } });
    mocks.workspaceIndex.mockResolvedValue({
      projects: [{ id: 'proj-1', name: 'Web Engine', path: 'C:/web-engine' }],
      tasks: Object.fromEntries(conversations.map(chat => [chat.id, { projectId: 'proj-1', archived: false, pinned: false }])),
    });
    mocks.removeProject.mockRejectedValueOnce(new Error('Second chat could not be deleted'));
    render(<App />);
    expect(await screen.findByRole('button', { name: 'First chat' })).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Open conversations' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Options for Web Engine' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete folder Web Engine' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Second chat could not be deleted');
    expect(screen.getByRole('button', { name: 'First chat' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Second chat' })).toBeVisible();
    expect(mocks.removeProject).toHaveBeenCalledWith('proj-1', ['first', 'second']);
    expect(mocks.deleteConversations).not.toHaveBeenCalled();
  });
});

describe('reference-style settings', () => {
  it('filters settings by purpose and returns to the saved draft', async () => {
    render(<App />);
    const message = await screen.findByRole('textbox', { name: 'Message' });
    await userEvent.clear(message);
    await userEvent.type(message, 'Review the project structure');
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.getByRole('heading', { name: 'General' })).toBeVisible();
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await userEvent.type(search, 'presentation');
    expect(screen.getByRole('button', { name: 'Settings: Chat' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Settings: General' })).not.toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, 'unmatched-setting');
    expect(screen.getByRole('status')).toHaveTextContent('No settings found');
    await userEvent.click(screen.getByRole('button', { name: 'Clear settings search' }));
    expect(screen.getByRole('button', { name: 'Settings: General' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Review the project structure');
  });

  it('saves permission changes in settings and shares the state with chat', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    await openSettingsSection('Tools & permissions');
    await userEvent.click(await screen.findByRole('radio', { name: 'Auto-approve reads' }));
    await waitFor(() => expect(mocks.saveRememberedTools).toHaveBeenLastCalledWith({ sources: [], tools: [], accessMode: 'autoApprove' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Full access' }));
    await waitFor(() => expect(mocks.saveRememberedTools).toHaveBeenLastCalledWith({ sources: [], tools: [], accessMode: 'fullAccess' }));
    expect(screen.getByText(/Enabled tools run automatically unless their settings require approval/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.getByRole('combobox', { name: 'Permission mode' })).toHaveValue('fullAccess');
  });

  it('keeps the previous permission mode when saving it fails', async () => {
    mocks.saveRememberedTools.mockRejectedValue(new Error('Could not write settings.'));
    render(<App />);
    await screen.findByRole('button', { name: 'Saved chat' });
    await openSettingsSection('Tools & permissions');
    await userEvent.click(await screen.findByRole('radio', { name: 'Ask for approval' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your tool selection was not saved: Could not write settings.');
    expect(screen.getByRole('radio', { name: 'Full access' })).toBeChecked();
  });

  it('persists appearance changes and restores the chosen theme on mount', async () => {
    localStorage.setItem('lmcode-theme', 'light');
    const app = render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Settings: Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(localStorage.getItem('lmcode-theme')).toBe('dark');
    app.unmount();
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Settings: Appearance' }));
    expect(screen.getByRole('button', { name: 'Use dark appearance' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Use light appearance' }));
  });

  it('finds Appearance by its controls and applies preferences to the saved conversation', async () => {
    await openChat();
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.queryByRole('button', { name: 'Use dark appearance' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'font');
    await userEvent.click(screen.getByRole('button', { name: 'Settings: Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ocean app color' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Text & code' }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Chat font' }));
    await userEvent.click(screen.getByRole('option', { name: 'IBM Plex Serif' }));
    fireEvent.change(screen.getByLabelText('Code size'), { target: { value: '16' } });
    await userEvent.click(screen.getByRole('tab', { name: 'Layout & motion' }));
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    await userEvent.click(screen.getByRole('button', { name: 'Wide' }));
    await userEvent.click(screen.getByRole('switch', { name: 'Reduce motion' }));
    expect(document.documentElement).toHaveAttribute('data-accent', 'blue');
    expect(document.documentElement).toHaveAttribute('data-density', 'compact');
    expect(document.documentElement).toHaveAttribute('data-chat-width', 'wide');
    expect(document.documentElement).toHaveAttribute('data-motion', 'reduced');
    expect(document.documentElement.style.getPropertyValue('--code-font-size')).toBe('16px');
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(await screen.findByText('Export this message')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Settings: Appearance' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
    expect(screen.getByRole('button', { name: 'Reset appearance' })).toBeDisabled();
    expect(document.documentElement).toHaveAttribute('data-accent', 'cobalt');
  });
});

describe('settings as a floating modal', () => {
  it('opens as a dialog over the chat and closes via the close button', async () => {
    render(<App />);
    await screen.findByRole('textbox', { name: 'Message' });
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    // The chat surface stays mounted underneath the modal.
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
  });
  it('closes on Escape and returns focus to the conversation', async () => {
    render(<App />);
    await screen.findByRole('textbox', { name: 'Message' });
    await userEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(dialog).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  });
});

it('restores focus to the opener when the settings modal closes', async () => {
  render(<App />);
  await screen.findByRole('textbox', { name: 'Message' });
  const trigger = screen.getByRole('button', { name: 'Open settings' });
  trigger.focus();
  await userEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Settings' });
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});


it('replaces the interrupted draft when a model round retries', async () => {
  mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi, rememberedTools: { sources: [], tools: [] } });
  let receive!: (event: ChatEvent) => void;
  let finish!: () => void;
  mocks.sendMessage.mockImplementation((_id: string, _content: string, callback: (event: ChatEvent) => void) => {
    receive = callback;
    return new Promise<void>(resolve => { finish = resolve; });
  });
  await openChat();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Run checks' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
  await act(async () => receive({ messageId: 'reply', content: 'Stale draft', reasoning: '' }));
  expect(await screen.findByText('Stale draft')).toBeInTheDocument();
  await act(async () => {
    receive({ messageId: 'reply', content: '', reasoning: '', replaceDraft: true, activity: 'Model connection interrupted · retrying…' });
    receive({ messageId: 'reply', content: 'Finished checks.', reasoning: '' });
  });
  expect(screen.queryByText(/Stale draft/)).not.toBeInTheDocument();
  expect(screen.getByText('Finished checks.')).toBeInTheDocument();
  mocks.messages.mockResolvedValue([{ id: 'reply', conversationId: 'chat', role: 'assistant', content: 'Finished checks.', status: 'complete', reasoning: '', createdAt: 1 }]);
  await act(async () => { finish(); });
});

it('streams tool-local channels and reconciles completion to persisted history', async () => {
  mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi, rememberedTools: { sources: [], tools: [] } });
  let receive!: (event: ChatEvent) => void;
  let finish!: () => void;
  mocks.sendMessage.mockImplementation((_id: string, _content: string, callback: (event: ChatEvent) => void) => {
    receive = callback;
    return new Promise<void>(resolve => { finish = resolve; });
  });
  await openChat();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Run checks' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
  const emit = (toolStream: NonNullable<ChatEvent['toolStream']>) => receive({ messageId: '', content: '', reasoning: '', toolStream });
  await act(async () => {
    emit({ type: 'started', toolCallId: 'fixture', toolName: 'execute_command', command: 'npm test' });
    emit({ type: 'outputChunk', toolCallId: 'fixture', stream: 'stdout', chunk: 'test passed' });
    emit({ type: 'outputChunk', toolCallId: 'fixture', stream: 'stderr', chunk: 'warning only' });
  });
  expect(await screen.findByTestId('status-running')).toHaveTextContent(/^npm test$/);
  expect(screen.queryByTestId('terminal-viewport')).toBeNull();
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('test passed');
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('warning only');
  await act(async () => { emit({ type: 'finished', toolCallId: 'fixture', exitCode: 0, durationMs: 123 }); });
  expect(screen.getByTestId('status-exit-0')).toBeInTheDocument();
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('test passed');
  const saved: Message = { id: 'saved-tool', conversationId: 'chat', role: 'tool', content: JSON.stringify({ request: { name: 'execute_command', arguments: { command: 'npm test' } }, result: { stdout: 'test passed', stderr: 'warning only', exitCode: 0, durationMs: 123 } }), status: 'complete', reasoning: '', createdAt: 1 };
  mocks.messages.mockResolvedValue([saved]);
  await act(async () => { finish(); });
  expect(toolOutput.read('chat', 'tool-fixture')).toEqual({ stdout: '', stderr: '' });
  expect(screen.getAllByTestId('command-run-card')).toHaveLength(1);
  expect(screen.getByTestId('status-exit-0')).toBeInTheDocument();
});

// Native stream ownership is the critical regression for a multi-session UI.
describe('independent running conversations', () => {
  function fixture() {
    saveDraft('one', ''); saveDraft('two', '');
    const conversations = [{ id: 'one', title: 'Research notes', updatedAt: 1 }, { id: 'two', title: 'Draft document', updatedAt: 2 }];
    const history: Record<string, Message[]> = Object.fromEntries(conversations.map(c => [c.id, [{ id: `${c.id}-user`, conversationId: c.id, role: 'user', content: `${c.title} context`, reasoning: '', status: 'complete', createdAt: 1 }]]));
    const channels = new Map<string, (event: ChatEvent) => void>();
    const finish = new Map<string, () => void>();
    const reject = new Map<string, (error: Error) => void>();
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, conversations, ...readyApi, rememberedTools: { sources: [], tools: [] } });
    mocks.messages.mockImplementation(async (id: string) => history[id] ?? []);
    mocks.sendMessage.mockImplementation((id: string, _text: string, callback: (event: ChatEvent) => void) => {
      channels.set(id, callback);
      return new Promise<void>((resolve, fail) => { finish.set(id, resolve); reject.set(id, fail); });
    });
    const emit = (id: string, content: string) => channels.get(id)!({ messageId: `${id}-answer`, content, reasoning: '' });
    async function submit(text: string) {
      fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(channels.size).toBeGreaterThan(0));
    }
    return { history, channels, finish, reject, emit, submit };
  }

  it('allows switching away while a new conversation is being created', async () => {
    const f = fixture();
    const index = { projects: [{ id: 'project', name: 'Workspace', path: 'C:/workspace' }], tasks: { one: { projectId: 'project' }, two: { projectId: 'project' } } };
    mocks.workspaceIndex.mockResolvedValue(index);
    let finishCreate!: (value: { id: string; title: string; updatedAt: number }) => void;
    mocks.createConversation.mockImplementationOnce(() => new Promise(resolve => { finishCreate = resolve; }));
    render(<App />);
    await screen.findByRole('button', { name: 'Research notes' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Start a new task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(finishCreate).toBeTypeOf('function'));
    const other = screen.getByRole('button', { name: 'Research notes' });
    expect(other).toBeEnabled();
    await userEvent.click(other);
    await screen.findByText('Research notes context');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Draft in the other conversation');
    await act(async () => finishCreate({ id: 'created', title: 'New task', updatedAt: 3 }));
    await waitFor(() => expect(f.channels.has('created')).toBe(true));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Draft in the other conversation');
    expect(screen.getByText('Research notes context')).toBeInTheDocument();
    await act(async () => f.emit('created', 'Background work'));
    expect(screen.queryByText('Background work')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(f.channels.has('one')).toBe(true));
    await act(async () => f.emit('one', 'Other session work'));
    expect(screen.getByText('Other session work')).toBeInTheDocument();
    expect(screen.queryByText('Background work')).not.toBeInTheDocument();
    await act(async () => f.finish.get('created')!());
    await act(async () => f.finish.get('one')!());
  });

  it('keeps a late creation failure with the old composer when New Chat is opened', async () => {
    fixture();
    saveDraft(null, '');
    mocks.workspaceIndex.mockResolvedValue({ projects: [{ id: 'project', name: 'Workspace', path: 'C:/workspace' }], tasks: {} });
    let failCreate!: (reason: Error) => void;
    mocks.createConversation.mockImplementationOnce(() => new Promise((_resolve, reject) => { failCreate = reject; }));
    render(<App />);
    const newChat = await screen.findByRole('button', { name: 'New thread' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Earlier request' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(failCreate).toBeTypeOf('function'));
    await userEvent.click(newChat);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop response' })).not.toBeInTheDocument());
    await act(async () => failCreate(new Error('Creation failed for the earlier request')));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    expect(screen.queryByText('Creation failed for the earlier request')).not.toBeInTheDocument();
  });

  it('keeps streams, drafts, completion and Stop attached to their conversation', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Research this topic');
    await act(async () => f.emit('one', 'First session is investigating.'));
    expect(screen.getByRole('button', { name: 'Draft document' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await screen.findByText('Draft document context');
    expect(screen.queryByText('First session is investigating.')).not.toBeInTheDocument();
    await f.submit('Draft the report');
    await waitFor(() => expect(f.channels.has('two')).toBe(true));
    await act(async () => { f.emit('one', ' New evidence.'); f.emit('two', 'Second session draft.'); });
    expect(screen.getByText('Second session draft.')).toBeInTheDocument();
    expect(screen.queryByText(/First session is investigating/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('two');
    expect(mocks.cancelGeneration).not.toHaveBeenCalledWith('one');
    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    expect(await screen.findByText('First session is investigating. New evidence.')).toBeInTheDocument();
    f.history.two.push({ id: 'two-final', conversationId: 'two', role: 'assistant', content: 'Document completed elsewhere.', reasoning: '', status: 'complete', createdAt: 2 });
    await act(async () => f.finish.get('two')!());
    expect(screen.queryByText('Document completed elsewhere.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Draft document' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    expect(await screen.findByText('Document completed elsewhere.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Follow up on the document');
    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    await act(async () => f.finish.get('one')!());
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Follow up on the document'));
  });

  it('does not let recovery polling overwrite a stream owned by this window', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Research this topic');
    await act(async () => f.emit('one', 'Live output that is not saved yet.'));
    mocks.listActiveRuns.mockResolvedValue([{ conversationId: 'one', instanceId: 'local', phase: 'running', cancellationRequested: false,
      state: 'generating', activity: 'Streaming', approvals: [] }]);
    // Exercise the same registration event as the desktop without sleeping through the idle fallback.
    const before = mocks.listActiveRuns.mock.calls.length;
    const handlers = mocks.onRunsChanged.mock.calls;
    await act(async () => handlers[handlers.length - 1][0]());
    await waitFor(() => expect(mocks.listActiveRuns.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByText('Live output that is not saved yet.')).toBeInTheDocument();
    mocks.listActiveRuns.mockResolvedValue([]);
    await act(async () => f.finish.get('one')!());
  }, 10000);

  it('renders journal-backed reasoning received on the live channel before a journal poll', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Research this topic');
    const base: SessionEvent = { id: 'typed-start', conversationId: 'one', runId: 'run-one', seq: 1,
      eventType: 'item.started', payload: { item: { id: 'thought-one', runId: 'run-one', round: 0, kind: 'reasoning', status: 'running', startedAt: Date.now(), payload: {} } },
      createdAt: Date.now() + 1, ignorable: false };
    await act(async () => {
      f.channels.get('one')!({ messageId: '', content: '', reasoning: '', item: base });
      f.channels.get('one')!({ messageId: '', content: '', reasoning: '', item: { ...base, id: 'typed-delta', seq: 2, eventType: 'item.delta', payload: { itemId: 'thought-one', delta: { text: 'Checking the evidence.' } } } });
      f.channels.get('one')!({ messageId: 'one-answer', content: '', reasoning: 'Checking the evidence.' });
    });
    const reasoning = screen.getByLabelText('Thinking');
    expect(await screen.findByTestId('live-pane')).toHaveTextContent('Checking the evidence.');
    fireEvent.click(reasoning);
    await waitFor(() => expect(screen.queryByTestId('live-pane')).toBeNull());
    expect(screen.getByText('Checking the evidence.')).toBeInTheDocument();
    await act(async () => f.finish.get('one')!());
  });

  it('steers ahead of queued prompts and resumes FIFO after cancellation settles', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Initial request');
    const input = screen.getByRole('textbox', { name: 'Message' });
    for (const text of ['First queued', 'Second queued']) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Queue follow-up' }));
    }
    expect(mocks.cancelGeneration).not.toHaveBeenCalled();
    let acknowledgeStop!: () => void;
    mocks.cancelGeneration.mockReturnValueOnce(new Promise<void>(resolve => { acknowledgeStop = resolve; }));
    fireEvent.change(input, { target: { value: 'Change direction' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop and send' }));
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('one');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    f.history.one.push({ ...f.history.one[0], id: 'accepted', content: 'Initial request' });
    await act(async () => f.reject.get('one')!(new Error('Generation cancelled.')));
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => acknowledgeStop());
    for (const [index, text] of ['Change direction', 'First queued', 'Second queued'].entries()) {
      await waitFor(() => expect(mocks.sendMessage.mock.calls[index + 1]?.slice(0, 2)).toEqual(['one', text]));
      await act(async () => f.finish.get('one')!());
    }
    expect(mocks.sendMessage).toHaveBeenCalledTimes(4);
    expect(screen.queryByLabelText('Cancel queued message')).toBeNull();
  });

  it('keeps the queue in its conversation if a response finishes in the background', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Initial request');
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Next request' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await screen.findByText('Draft document context');
    await act(async () => f.finish.get('one')!());
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    await waitFor(() => expect(mocks.sendMessage.mock.calls[1]?.slice(0, 2)).toEqual(['one', 'Next request']));
    await act(async () => f.finish.get('one')!());
  });

  it('shows a queued session and restores its prompt when stopped without affecting another chat', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Queued research request');
    await act(async () => f.channels.get('one')!({ messageId: '', content: '', reasoning: '', state: 'queued', activity: 'Waiting for a response slot…' }));
    expect(screen.getByRole('button', { name: 'Research notes' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for a response slot');
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await screen.findByText('Draft document context');
    await f.submit('Continue drafting');
    await waitFor(() => expect(f.channels.has('two')).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('one');
    expect(mocks.cancelGeneration).not.toHaveBeenCalledWith('two');
    await act(async () => f.reject.get('one')!(new Error('Message cancelled before generation; it was not saved.')));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Queued research request'));
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await act(async () => f.emit('two', 'Still working.'));
    expect(screen.getByText('Still working.')).toBeInTheDocument();
    await act(async () => f.finish.get('two')!());
  });

  it('restores a live rejected prompt and clears only its own staged recovery row', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Try this prompt');
    await act(async () => f.channels.get('one')!({ messageId: '', content: '', reasoning: '', pendingTurnId: 'staged-one' }));
    await act(async () => f.reject.get('one')!(new Error('Agent unavailable')));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Try this prompt'));
    expect(mocks.discardPendingTurn).toHaveBeenCalledExactlyOnceWith('one', 'staged-one');
    expect(screen.queryByRole('region', { name: 'Saved unsent request' })).toBeNull();
  });

  it('offers an unsent saved request for explicit recovery without replaying it on open', async () => {
    const f = fixture();
    const saved = { id: 'pending-one', conversationId: 'one', content: 'Saved queued request', createdAt: 1 };
    const bootstrap = await mocks.bootstrap();
    mocks.bootstrap.mockResolvedValue({ ...bootstrap, pendingConversationIds: ['one'] });
    mocks.getPendingTurn.mockImplementation(async (id: string) => id === 'one' ? saved : null);
    render(<App />);
    expect(await screen.findByText('Not sent')).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    expect(await screen.findByRole('region', { name: 'Saved unsent request' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Research notes' })).toBeVisible();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText('Saved queued request')).toBeVisible();
    mocks.getPendingTurn.mockResolvedValue(null);
    await userEvent.click(screen.getByRole('button', { name: 'Send saved request' }));
    await waitFor(() => expect(f.channels.has('one')).toBe(true));
    const call = mocks.sendMessage.mock.calls[mocks.sendMessage.mock.calls.length - 1];
    expect(call[1]).toBe('Saved queued request');
    expect(call[7]).toBe('pending-one');
    await act(async () => f.finish.get('one')!());
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved unsent request' })).not.toBeInTheDocument());
  });

  it('requires an explicit discard of an unsent saved request', async () => {
    fixture();
    mocks.getPendingTurn.mockResolvedValue({ id: 'saved-id', conversationId: 'one', content: 'Saved request', createdAt: 1 });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByRole('region', { name: 'Saved unsent request' });
    mocks.confirm.mockResolvedValueOnce(false);
    await userEvent.click(screen.getByRole('button', { name: 'Discard saved request' }));
    expect(mocks.discardPendingTurn).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Discard saved request' }));
    await waitFor(() => expect(mocks.discardPendingTurn).toHaveBeenCalledWith('one', 'saved-id'));
    expect(screen.queryByRole('region', { name: 'Saved unsent request' })).not.toBeInTheDocument();
  });

  it('recovers the exact saved image-attachment payload', async () => {
    const f = fixture();
    const content = JSON.stringify({ kind: 'lmcode-attachments-v1', text: 'Review this', attachments: [{ name: 'screen.png', content: '', imageUrl: 'data:image/png;base64,AA==' }] });
    mocks.getPendingTurn.mockResolvedValue({ id: 'image-request', conversationId: 'one', content, createdAt: 1 });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByRole('region', { name: 'Saved unsent request' });
    const preview = screen.getByRole('button', { name: 'Enlarge screen.png' });
    expect(within(preview).getByRole('img', { name: 'screen.png' })).toHaveAttribute('src', 'data:image/png;base64,AA==');
    await userEvent.click(preview);
    await userEvent.click(await screen.findByRole('button', { name: 'Close preview' }));
    mocks.getPendingTurn.mockResolvedValue(null);
    await userEvent.click(screen.getByRole('button', { name: 'Send saved request' }));
    await waitFor(() => expect(f.channels.has('one')).toBe(true));
    const call = mocks.sendMessage.mock.calls[mocks.sendMessage.mock.calls.length - 1];
    expect(call[1]).toBe(content);
    expect(call[7]).toBe('image-request');
    await act(async () => f.finish.get('one')!());
  });

  it('restores a rejected hidden prompt to its original draft', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Keep this rejected research prompt');
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await screen.findByText('Draft document context');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Keep this document draft');
    await act(async () => f.reject.get('one')!(new Error('Request rejected before persistence')));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this document draft');
    expect(screen.queryByText('Request rejected before persistence')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this rejected research prompt'));
    expect(screen.getByRole('alert')).toHaveTextContent('Request rejected before persistence');
  });

  it('ignores a delayed completion snapshot after a newer session refresh', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context'); await f.submit('Research');
    await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
    await screen.findByText('Draft document context'); await f.submit('Write');
    await waitFor(() => expect(f.channels.size).toBe(2));
    const oldSnapshot = await mocks.bootstrap();
    let resolveOld!: (value: typeof oldSnapshot) => void;
    mocks.bootstrap.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    mocks.bootstrap.mockResolvedValueOnce({ ...oldSnapshot, conversations: oldSnapshot.conversations.map((item: { id: string }) => item.id === 'two' ? { ...item, title: 'Updated document' } : item) });
    await act(async () => f.finish.get('one')!());
    await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Research notes' })).toBeInTheDocument());
    await act(async () => f.finish.get('two')!());
    expect(await screen.findByRole('button', { name: 'Updated document' })).toBeInTheDocument();
    await act(async () => resolveOld(oldSnapshot));
    expect(screen.getByRole('button', { name: 'Updated document' })).toBeInTheDocument();
  });

  it('keeps a saved answer when the conversation list cannot refresh', async () => {
    const f = fixture();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context'); await f.submit('Research');
    f.history.one.push({ id: 'saved-answer', conversationId: 'one', role: 'assistant', content: 'Saved answer', reasoning: '', status: 'complete', createdAt: 2 });
    mocks.bootstrap.mockRejectedValueOnce(new Error('List unavailable'));
    await act(async () => f.finish.get('one')!());
    expect(await screen.findByText('Saved answer')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh threads: List unavailable');
  });

  it('queues approvals across sessions and closes only the named request', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
    try {
      const f = fixture();
      render(<App />);
      await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
      await screen.findByText('Research notes context'); await f.submit('Research');
      await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
      await screen.findByText('Draft document context'); await f.submit('Write');
      await waitFor(() => expect(f.channels.size).toBe(2));
      const approval = (id: string) => ({ id, connector: 'Workspace', name: 'write_file', arguments: { path: 'report.md' } });
      // The later-created session asks first. A subsequent request from the
      // earlier session must not replace a form the user is already reading.
      await act(async () => f.channels.get('two')!({ messageId: '', content: '', reasoning: '', approval: approval('approve-two') }));
      expect(screen.getByText('Thread: Draft document')).toBeInTheDocument();
      await act(async () => f.channels.get('one')!({ messageId: '', content: '', reasoning: '', approval: approval('approve-one') }));
      expect(screen.getByText('Thread: Draft document')).toBeInTheDocument();
      await act(async () => f.channels.get('two')!({ messageId: '', content: '', reasoning: '', approval: { ...approval('approve-two'), closed: true } }));
      expect(screen.queryByRole('dialog', { name: 'Write report.md?' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
      expect(screen.getByText('Thread: Research notes')).toBeInTheDocument();
      await act(async () => f.channels.get('two')!({ messageId: '', content: '', reasoning: '', approval: approval('approve-two-next') }));
      fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
      await waitFor(() => expect(mocks.resolveToolApproval).toHaveBeenCalledWith('approve-one', true));
      await act(async () => f.channels.get('one')!({ messageId: '', content: '', reasoning: '', approval: { ...approval('approve-one'), closed: true } }));
      expect(screen.queryByRole('dialog', { name: 'Write report.md?' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Draft document' }));
      expect(screen.getByText('Thread: Draft document')).toBeInTheDocument();
      // A delayed close for the previous session cannot dismiss this dialog.
      await act(async () => f.channels.get('one')!({ messageId: '', content: '', reasoning: '', approval: { ...approval('approve-one'), closed: true } }));
      expect(screen.getByText('Thread: Draft document')).toBeInTheDocument();
      await act(async () => { f.finish.get('one')!(); f.finish.get('two')!(); });
    } finally {
      if (original) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    }
  });

  it('creates and runs a second conversation in the same project folder while the first is still running', async () => {
    const f = fixture();
    const index = {
      projects: [{ id: 'proj-a', name: 'Website', path: 'C:/website' }],
      tasks: { one: { projectId: 'proj-a', archived: false, pinned: false } },
    };
    mocks.workspaceIndex.mockResolvedValue(index);
    mocks.createConversation.mockResolvedValue({ id: 'created-in-folder', title: 'Second section', updatedAt: 3 });
    mocks.saveTaskMeta.mockImplementation(async (id: string, meta: { projectId: string | null; archived: boolean; pinned: boolean }) => ({
      projects: index.projects,
      tasks: { ...index.tasks, [id]: meta },
    }));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Research notes' }));
    await screen.findByText('Research notes context');
    await f.submit('Update header code');
    await act(async () => f.emit('one', 'Updating header...'));

    const newChatInFolder = screen.getByRole('button', { name: 'New thread in Website' });
    expect(newChatInFolder).toBeEnabled();
    await userEvent.click(newChatInFolder);
    expect(screen.queryByText('Updating header...')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Update footer code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mocks.createConversation).toHaveBeenCalledWith('proj-a', { harness: 'lmcode' }));
    await waitFor(() => expect(f.channels.has('created-in-folder')).toBe(true));

    await act(async () => {
      f.emit('one', ' Header done.');
      f.emit('created-in-folder', 'Updating footer...');
    });
    expect(screen.getByText('Updating footer...')).toBeInTheDocument();
    expect(screen.queryByText(/Updating header/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Research notes' }));
    expect(await screen.findByText('Updating header... Header done.')).toBeInTheDocument();

    await act(async () => {
      f.finish.get('one')!();
      f.finish.get('created-in-folder')!();
    });
  });

  it('restores folder scoping after clearing No Project when starting a new chat in a folder', async () => {
    const f = fixture();
    const index = {
      projects: [{ id: 'proj-a', name: 'Website', path: 'C:/website' }],
      tasks: {},
    };
    mocks.workspaceIndex.mockResolvedValue(index);
    mocks.createConversation.mockResolvedValue({ id: 'created-after-clear', title: 'Scoped task', updatedAt: 4 });
    render(<App />);
    const picker = await screen.findByRole('button', { name: 'Website', expanded: false });
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole('button', { name: 'No Project' }));
    await userEvent.click(screen.getByRole('button', { name: 'New thread in Website' }));

    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Edit styles' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mocks.createConversation).toHaveBeenCalledWith('proj-a', { harness: 'lmcode' }));
    await waitFor(() => expect(f.channels.has('created-after-clear')).toBe(true));
    await act(async () => f.finish.get('created-after-clear')!());
  });
});

it('serializes workspace navigation and ignores a superseded project selection', async () => {
  saveDraft('one', ''); saveDraft('two', '');
  mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, conversations: [{ id: 'one', title: 'First task', updatedAt: 1 }, { id: 'two', title: 'Second task', updatedAt: 2 }], rememberedTools: { sources: [], tools: [] } });
  mocks.workspaceIndex.mockResolvedValue({ projects: [{ id: 'p-one', name: 'First project', path: 'C:/first' }, { id: 'p-two', name: 'Second project', path: 'C:/second' }], tasks: { one: { projectId: 'p-one' }, two: { projectId: 'p-two' } } });
  mocks.messages.mockImplementation(async (id: string) => [{ id: `msg-${id}`, conversationId: id, role: 'user', content: `Content for ${id}`, reasoning: '', status: 'complete', createdAt: 1 }]);
  let releaseFirst!: () => void;
  mocks.setWorkspace.mockImplementationOnce(() => new Promise<void>(resolve => { releaseFirst = resolve; })).mockResolvedValue(undefined);
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'First task' }));
  await waitFor(() => expect(mocks.setWorkspace).toHaveBeenCalledWith('C:/first'));
  await userEvent.click(screen.getByRole('button', { name: 'Second task' }));
  expect(mocks.setWorkspace).toHaveBeenCalledTimes(1);
  await act(async () => releaseFirst());
  expect(await screen.findByText('Content for two')).toBeInTheDocument();
  expect(document.querySelector('.codex-folder-header.active-folder')).toHaveTextContent('Second project');
  expect(mocks.setWorkspace).toHaveBeenLastCalledWith('C:/second');
  expect(mocks.messages).not.toHaveBeenCalledWith('one');
  expect(screen.queryByText('Content for one')).not.toBeInTheDocument();
});

it('keeps reused call ids in distinct rounds and separates their output', async () => {
  mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi, rememberedTools: { sources: [], tools: [] } });
  let receive!: (event: ChatEvent) => void;
  let finish!: () => void;
  mocks.sendMessage.mockImplementation((_id: string, _content: string, callback: (event: ChatEvent) => void) => {
    receive = callback;
    return new Promise<void>(resolve => { finish = resolve; });
  });
  await openChat();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Run two independent commands' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
  const emit = (stepId: string, toolStream: NonNullable<ChatEvent['toolStream']>) => receive({ runId: 'audit-run', stepId, messageId: '', content: '', reasoning: '', toolStream });
  await act(async () => {
    emit('step-0', { type: 'started', toolCallId: 'textcall_0', toolName: 'execute_command', command: 'printf first-command' });
    emit('step-0', { type: 'outputChunk', toolCallId: 'textcall_0', stream: 'stdout', chunk: 'first-result\n' });
    emit('step-0', { type: 'finished', toolCallId: 'textcall_0', exitCode: 0, durationMs: 1 });
  });
  await act(async () => {
    emit('step-1', { type: 'started', toolCallId: 'textcall_0', toolName: 'execute_command', command: 'printf second-command' });
    emit('step-1', { type: 'outputChunk', toolCallId: 'textcall_0', stream: 'stdout', chunk: 'second-result\n' });
  });
  const cards = screen.getAllByTestId('command-run-card');
  expect(cards).toHaveLength(2);
  expect(cards[0]).toHaveTextContent('printf first-command');
  expect(cards[1]).toHaveTextContent('printf second-command');
  if (!cards[0].hasAttribute('open')) fireEvent.click(cards[0].querySelector('summary')!);
  if (!cards[1].hasAttribute('open')) fireEvent.click(cards[1].querySelector('summary')!);
  expect(cards[0]).toHaveTextContent('first-result');
  expect(cards[0]).not.toHaveTextContent('second-result');
  expect(cards[1]).toHaveTextContent('second-result');
  expect(cards[1]).not.toHaveTextContent('first-result');
  await act(async () => emit('step-1', { type: 'finished', toolCallId: 'textcall_0', exitCode: 0, durationMs: 2 }));
  await act(async () => finish());
});

it('opens and reopens connected agents without relaunching provider checks or home shortcuts', async () => {
  render(<App />);
  await screen.findByRole('textbox', { name: 'Message' });
  expect(screen.queryByLabelText('Agent accounts')).not.toBeInTheDocument();
  for (let visit = 0; visit < 2; visit++) {
    await openSettingsSection('Connected agents');
    expect(screen.getByRole('heading', { name: 'Connected agents' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  }
  expect(mocks.getProviderHubSnapshot).toHaveBeenCalledTimes(1);
});

it('lets the user switch default provider and model away from OpenCode to ChatGPT in the picker and General settings', async () => {
  mocks.getProviderHubSnapshot.mockResolvedValue({
    checkedAt: Date.now(),
    drivers: [],
    config: {
      defaultInstanceId: 'opencode',
      projectOverrides: {},
      favorites: [],
      instances: [
        {
          id: 'opencode',
          driver: 'opencode',
          displayName: 'OpenCode',
          enabled: true,
          binaryPath: 'opencode',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'opencode/beam-free',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'codex',
          driver: 'codex',
          displayName: 'ChatGPT',
          enabled: true,
          binaryPath: 'codex',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'gpt-5.4',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
      ],
    },
    statuses: [
      {
        instanceId: 'opencode',
        driver: 'opencode',
        displayName: 'OpenCode',
        enabled: true,
        isDefault: true,
        installed: true,
        resolvedPath: '/usr/bin/opencode',
        version: '2.2.6',
        protocol: 'CLI JSON',
        safetyNote: '',
        auth: { status: 'authenticated', email: null, planLabel: 'OpenCode', method: 'opencode', hint: '' },
        models: [
          {
            id: 'opencode/beam-free',
            name: 'beam-free (opencode)',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
        ],
        supportedModes: ['default'],
        checkedAt: Date.now(),
        error: null,
        connected: true,
      },
      {
        instanceId: 'codex',
        driver: 'codex',
        displayName: 'ChatGPT',
        enabled: true,
        isDefault: false,
        installed: true,
        resolvedPath: '/usr/bin/codex',
        version: '0.174.0',
        protocol: 'App Server',
        safetyNote: '',
        auth: { status: 'authenticated', email: 'me@example.com', planLabel: 'ChatGPT', method: 'oauth', hint: '' },
        models: [
          {
            id: 'gpt-5.4',
            name: 'GPT-5.4',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
          {
            id: 'gpt-5.4-mini',
            name: 'GPT-5.4 Mini',
            description: '',
            isDefault: false,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
        ],
        supportedModes: ['default'],
        checkedAt: Date.now(),
        error: null,
        connected: true,
      },
    ],
  });

  render(<App />);
  await screen.findByRole('button', { name: /OpenCode · beam-free/ });

  // Open the composer model picker, switch to ChatGPT, and set GPT-5.4 Mini as the new default
  await userEvent.click(screen.getByRole('button', { name: /OpenCode · beam-free/ }));
  await userEvent.click(screen.getByRole('button', { name: /^ChatGPT/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Set GPT-5.4 Mini as default' }));

  await waitFor(() => {
    expect(mocks.saveProviderHubConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultInstanceId: 'codex',
        instances: expect.arrayContaining([
          expect.objectContaining({ id: 'codex', model: 'gpt-5.4-mini' }),
        ]),
      }),
    );
  });

  // The active new-chat composer reflects the updated default immediately
  await waitFor(() => {
    expect(screen.getByRole('button', { name: /ChatGPT · GPT-5\.4 Mini/ })).toBeInTheDocument();
  });
});

it('controls view zoom with Ctrl+Plus, Ctrl+Minus, Ctrl+0, Ctrl+Wheel, and the View menu', async () => {
  render(<App />);
  await screen.findByRole('textbox', { name: 'Message' });

  expect(screen.queryByRole('button', { name: /Zoom .*, reset to 100%/ })).not.toBeInTheDocument();

  fireEvent.keyDown(window, { key: '=', ctrlKey: true });
  expect(screen.getByRole('button', { name: 'Zoom 110%, reset to 100%' })).toBeInTheDocument();

  fireEvent.wheel(window, { deltaY: -120, ctrlKey: true });
  expect(screen.getByRole('button', { name: 'Zoom 125%, reset to 100%' })).toBeInTheDocument();

  fireEvent.wheel(window, { deltaY: 120, ctrlKey: true });
  expect(screen.getByRole('button', { name: 'Zoom 110%, reset to 100%' })).toBeInTheDocument();

  fireEvent.keyDown(window, { key: '-', ctrlKey: true });
  expect(screen.queryByRole('button', { name: /Zoom .*, reset to 100%/ })).not.toBeInTheDocument();

  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } });
  try {
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true });
    const search = await screen.findByRole('combobox', { name: 'Search commands' });
    fireEvent.change(search, { target: { value: 'Zoom in' } });
    await userEvent.click(await screen.findByRole('button', { name: /Zoom in/ }));
  } finally {
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  }
  const badge = screen.getByRole('button', { name: 'Zoom 110%, reset to 100%' });
  await userEvent.click(badge);
  expect(screen.queryByRole('button', { name: /Zoom .*, reset to 100%/ })).not.toBeInTheDocument();
});

it('omits File, Edit, View, and Help menus while integrating sidebar toggle, logo, and navigation controls into the column header', async () => {
  await openChat();
  expect(document.querySelector('.app-menubar')).toBeNull();
  for (const label of ['File', 'Edit', 'View', 'Help']) {
    expect(screen.queryByText(label, { selector: 'summary' })).not.toBeInTheDocument();
  }
  const sidebarHeader = document.querySelector('.sidebar-top-bar') as HTMLElement;
  expect(sidebarHeader).not.toBeNull();
  const orderedLabels = Array.from(sidebarHeader.querySelectorAll('button')).map(btn => btn.getAttribute('aria-label'));
  expect(orderedLabels).toEqual(['Toggle sidebar', 'LM Code home', 'Back', 'Forward']);
  const conversationHeader = screen.getByLabelText('Thread toolbar');
  expect(within(conversationHeader).getByRole('button', { name: 'Minimize window' })).toBeInTheDocument();
  expect(conversationHeader.querySelector('.conversation-topbar-breadcrumb .chat-mark')).toBeNull();
  expect(within(sidebarHeader).getByRole('button', { name: 'LM Code home' })).not.toHaveTextContent('LM Code');

  await userEvent.click(within(sidebarHeader).getByRole('button', { name: 'Toggle sidebar' }));
  expect(document.querySelector('.sidebar-top-bar')).toBeNull();
  const collapsedLabels = Array.from(conversationHeader.querySelectorAll('.conversation-topbar-nav button')).map(btn => btn.getAttribute('aria-label'));
  expect(collapsedLabels).toEqual(['Toggle sidebar', 'LM Code home', 'Back', 'Forward']);
});

it('does not render a Trajectory viewer for active conversations', async () => {
  await openChat();
  expect(document.querySelector('.trajectory')).toBeNull();
  expect(screen.queryByText(/Trajectory/)).toBeNull();
});

it('restores the last used project folder on startup and keeps using it for new chats instead of the first folder', async () => {
  const index = {
    projects: [
      { id: 'agent-test', name: 'agent test', path: 'C:/agent-test' },
      { id: 'lm-code', name: 'lm-code', path: 'C:/lm-code' },
    ],
    tasks: {
      unfiled: { projectId: null, archived: false, pinned: false },
    },
    lastProjectId: 'lm-code',
  };
  mocks.bootstrap.mockResolvedValue({
    ...baseBootstrap,
    conversations: [{ id: 'unfiled', title: 'Unfiled chat', updatedAt: 1 }],
    rememberedTools: { sources: [], tools: [] },
  });
  mocks.workspaceIndex.mockResolvedValue(index);
  mocks.getWorkspace.mockResolvedValue({ path: 'C:/lm-code' });
  mocks.messages.mockResolvedValue([{ id: 'm1', conversationId: 'unfiled', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 1 }]);

  render(<App />);
  // Restores last used folder on startup instead of defaulting to 'agent test'
  expect(await screen.findByRole('button', { name: 'lm-code', expanded: false })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'agent test', expanded: false })).not.toBeInTheDocument();

  // Even after temporarily selecting No Project, creating a new chat uses the last used folder
  await userEvent.click(screen.getByRole('button', { name: 'lm-code', expanded: false }));
  await userEvent.click(await screen.findByRole('button', { name: 'No Project' }));
  expect(screen.getByRole('button', { name: 'No Project', expanded: false })).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
  expect(await screen.findByRole('button', { name: 'lm-code', expanded: false })).toBeInTheDocument();
  expect(mocks.setWorkspace).toHaveBeenLastCalledWith('C:/lm-code');

  // Even after opening an unfiled chat, Ctrl+N uses the last used folder
  await userEvent.click(screen.getByRole('button', { name: 'Unfiled chat' }));
  await screen.findByText('Hello');
  fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
  expect(await screen.findByRole('button', { name: 'lm-code', expanded: false })).toBeInTheDocument();
});

it('falls back to matching getWorkspace path on startup when lastProjectId is absent', async () => {
  mocks.workspaceIndex.mockResolvedValue({
    projects: [
      { id: 'agent-test', name: 'agent test', path: 'C:/agent-test' },
      { id: 'lm-code', name: 'lm-code', path: 'C:/lm-code' },
    ],
    tasks: {},
  });
  mocks.getWorkspace.mockResolvedValue({ path: 'C:/lm-code' });

  render(<App />);
  expect(await screen.findByRole('button', { name: 'lm-code', expanded: false })).toBeInTheDocument();
});

it('keeps the selected model across new chats, project switches, and other chats, resetting to default only on restart', async () => {
  const hubSnapshot = {
    checkedAt: Date.now(),
    drivers: [],
    config: {
      defaultInstanceId: 'opencode',
      projectOverrides: {},
      favorites: [],
      instances: [
        {
          id: 'opencode',
          driver: 'opencode',
          displayName: 'OpenCode',
          enabled: true,
          binaryPath: 'opencode',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'opencode/beam-free',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'codex',
          driver: 'codex',
          displayName: 'ChatGPT',
          enabled: true,
          binaryPath: 'codex',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'gpt-5.4',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
      ],
    },
    statuses: [
      {
        instanceId: 'opencode',
        driver: 'opencode',
        displayName: 'OpenCode',
        enabled: true,
        isDefault: true,
        installed: true,
        resolvedPath: '/usr/bin/opencode',
        version: '2.2.6',
        protocol: 'CLI JSON',
        safetyNote: '',
        auth: { status: 'authenticated', email: null, planLabel: 'OpenCode', method: 'opencode', hint: '' },
        models: [
          {
            id: 'opencode/beam-free',
            name: 'beam-free (opencode)',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
        ],
        supportedModes: ['default'],
        checkedAt: Date.now(),
        error: null,
        connected: true,
      },
      {
        instanceId: 'codex',
        driver: 'codex',
        displayName: 'ChatGPT',
        enabled: true,
        isDefault: false,
        installed: true,
        resolvedPath: '/usr/bin/codex',
        version: '0.174.0',
        protocol: 'App Server',
        safetyNote: '',
        auth: { status: 'authenticated', email: 'me@example.com', planLabel: 'ChatGPT', method: 'oauth', hint: '' },
        models: [
          {
            id: 'gpt-5.4',
            name: 'GPT-5.4',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
          {
            id: 'gpt-5.4-mini',
            name: 'GPT-5.4 Mini',
            description: '',
            isDefault: false,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
        ],
        supportedModes: ['default'],
        checkedAt: Date.now(),
        error: null,
        connected: true,
      },
    ],
  };

  mocks.getProviderHubSnapshot.mockResolvedValue(hubSnapshot);
  mocks.workspaceIndex.mockResolvedValue({
    projects: [
      { id: 'proj-a', name: 'Project A', path: 'C:/proj-a' },
      { id: 'proj-b', name: 'Project B', path: 'C:/proj-b' },
    ],
    tasks: {
      chat: { projectId: 'proj-b', archived: false, pinned: false },
    },
    lastProjectId: 'proj-a',
  });
  mocks.getConversationHarness.mockResolvedValue({
    defaultHarness: 'opencode',
    overrideHarness: 'opencode',
    effectiveHarness: 'opencode',
    effectiveModel: 'opencode/beam-free',
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
    overrideModel: 'opencode/beam-free',
    overrideReasoningEffort: null,
    externalSessionId: null,
  });
  mocks.setConversationHarness.mockResolvedValue({
    defaultHarness: 'opencode',
    overrideHarness: 'codex',
    effectiveHarness: 'codex',
    effectiveModel: 'gpt-5.4-mini',
    effectiveReasoningEffort: null,
    effectiveApprovalMode: 'default',
    overrideModel: 'gpt-5.4-mini',
    overrideReasoningEffort: null,
    externalSessionId: null,
  });
  mocks.sendMessage.mockResolvedValue(undefined);

  const firstRun = render(<App />);
  await screen.findByRole('button', { name: /OpenCode · beam-free/ });

  // Switch active model to ChatGPT · GPT-5.4 Mini
  await userEvent.click(screen.getByRole('button', { name: /OpenCode · beam-free/ }));
  await userEvent.click(screen.getByRole('button', { name: /^ChatGPT/ }));
  await userEvent.click(screen.getByRole('button', { name: /^GPT-5\.4 Mini/ }));
  expect(screen.getByRole('button', { name: /ChatGPT · GPT-5\.4 Mini/ })).toBeInTheDocument();
  expect(mocks.saveProviderHubConfig).not.toHaveBeenCalled();

  // Creating a new chat keeps GPT-5.4 Mini
  await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
  expect(screen.getByRole('button', { name: /ChatGPT · GPT-5\.4 Mini/ })).toBeInTheDocument();

  // Switching project folder keeps GPT-5.4 Mini
  await userEvent.click(screen.getByRole('button', { name: 'Project A', expanded: false }));
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Select project' })).getByRole('option', { name: 'Project B' }));
  expect(screen.getByRole('button', { name: /ChatGPT · GPT-5\.4 Mini/ })).toBeInTheDocument();

  // Opening another project's existing chat keeps GPT-5.4 Mini (does not revert to its old opencode model)
  await userEvent.click(screen.getByRole('button', { name: 'Saved chat' }));
  await screen.findByText('Export this message');
  expect(screen.getByRole('button', { name: /ChatGPT · GPT-5\.4 Mini/ })).toBeInTheDocument();

  mocks.saveConversationTools.mockClear();
  // Sending in that existing chat persists GPT-5.4 Mini onto that conversation before sendMessage
  let finish!: () => void;
  mocks.sendMessage.mockImplementationOnce((_id, _content, emit) => new Promise<void>(resolve => {
    finish = resolve;
    emit({ runId: 'running-codex', messageId: 'assistant', content: 'Working', reasoning: '' });
  }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Run with current model' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mocks.setConversationHarness).toHaveBeenCalledWith('chat', 'codex', {
    model: 'gpt-5.4-mini',
    reasoningEffort: '',
    approvalMode: 'default',
  }));
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());

  expect(mocks.saveConversationTools).not.toHaveBeenCalled();
  expect(mocks.sendMessage.mock.lastCall?.slice(3, 5)).toEqual([[], []]);
  expect(mocks.sendMessage.mock.lastCall?.[10]).toBe('codex');

  mocks.steerGeneration.mockResolvedValueOnce(undefined);
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Keep the schema' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Steer now' }));
  await waitFor(() => expect(mocks.steerGeneration).toHaveBeenCalledWith('chat', 'running-codex', 'Keep the schema'));
  const composer = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(composer, { target: { value: 'Use the existing tests' } });
  fireEvent.click(screen.getByRole('button', { name: 'Queue follow-up' }));
  fireEvent.change(composer, { target: { value: 'Unsent draft' } });
  mocks.steerGeneration.mockRejectedValueOnce(new Error('Delivery was not confirmed.'));
  fireEvent.click(screen.getByLabelText('Steer with queued message 1'));
  await screen.findByText(/Queue paused/);
  expect(mocks.steerGeneration).toHaveBeenLastCalledWith('chat', 'running-codex', 'Use the existing tests');
  expect(composer).toHaveValue('Unsent draft');
  expect(screen.getByText(/Queued next: Use the existing tests/)).toBeVisible();
  expect(mocks.cancelGeneration).not.toHaveBeenCalled();
  await act(async () => finish());

  // Turning off and turning on the application returns to the configured default model
  firstRun.unmount();
  render(<App />);
  expect(await screen.findByRole('button', { name: /OpenCode · beam-free/ })).toBeInTheDocument();
});

it('keeps a selected built-in API model across new chats and existing chats without overwriting startup default', async () => {
  mocks.bootstrap.mockResolvedValue({
    ...baseBootstrap,
    providers: [
      {
        id: 'openai-api',
        name: 'OpenAI',
        apiFormat: 'openai-responses',
        baseUrl: 'https://api.openai.com/v1',
        hasApiKey: true,
        verified: true,
        lastTestedAt: 1,
        models: [{ id: 'gpt-4o', contextLength: 128000, maxOutputTokens: 16384, toolSupport: 'supported' }],
      },
    ],
    preferredModel: { providerId: null, modelId: '' },
    rememberedTools: { sources: [], tools: [] },
  });

  const firstRun = render(<App />);
  await screen.findByRole('button', { name: /Choose a model/ });

  // Switch to OpenAI · gpt-4o in composer picker
  await userEvent.click(screen.getByRole('button', { name: /Choose a model/ }));
  await userEvent.click(screen.getByRole('button', { name: /^OpenAI/ }));
  await userEvent.click(screen.getByRole('button', { name: /^gpt-4o/ }));
  expect(await screen.findByRole('button', { name: /OpenAI · gpt-4o/ })).toBeInTheDocument();
  expect(mocks.savePreferredModel).not.toHaveBeenCalled();

  // New chat keeps gpt-4o
  await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
  expect(screen.getByRole('button', { name: /OpenAI · gpt-4o/ })).toBeInTheDocument();

  // Opening an existing chat keeps gpt-4o
  await userEvent.click(screen.getByRole('button', { name: 'Saved chat' }));
  await screen.findByText('Export this message');
  expect(screen.getByRole('button', { name: /OpenAI · gpt-4o/ })).toBeInTheDocument();

  // Restart returns to the unconfigured default
  firstRun.unmount();
  render(<App />);
  expect(await screen.findByRole('button', { name: /Choose a model/ })).toBeInTheDocument();
});

it('moves a bottom project folder to the top immediately when opening a chat and sending a prompt, and shows the running animation', async () => {
  const folderNames = () => Array.from(
    document.querySelectorAll('.codex-project-group:not(.sidebar-archived-group):not(.sidebar-running-group) .codex-folder-name'),
    el => el.textContent,
  );
  mocks.bootstrap.mockResolvedValue({
    ...baseBootstrap,
    ...readyApi,
    conversations: [
      { id: 'chat-a', title: 'Alpha chat', updatedAt: 2000 },
      { id: 'chat-b', title: 'Beta chat', updatedAt: 1000 },
    ],
    rememberedTools: { sources: [], tools: [] },
  });
  mocks.workspaceIndex.mockResolvedValue({
    projects: [
      { id: 'proj-a', name: 'Project A', path: 'C:/proj-a' },
      { id: 'proj-b', name: 'Project B', path: 'C:/proj-b' },
    ],
    tasks: {
      'chat-a': { projectId: 'proj-a', archived: false, pinned: false },
      'chat-b': { projectId: 'proj-b', archived: false, pinned: false },
    },
    lastProjectId: 'proj-a',
    projectUsedAt: { 'proj-a': 2000, 'proj-b': 1000 },
  });
  mocks.messages.mockImplementation(async (id: string) => [
    { id: `msg-${id}`, conversationId: id, role: 'user', content: `Context for ${id}`, reasoning: '', status: 'complete', createdAt: 1 },
  ]);
  let releaseSend!: () => void;
  mocks.sendMessage.mockImplementation(() => new Promise<void>(resolve => { releaseSend = resolve; }));

  render(<App />);
  await screen.findByRole('button', { name: 'Alpha chat' });
  expect(folderNames()).toEqual(['Project A', 'Project B']);

  // Open chat in bottom folder Project B and send a prompt.
  await userEvent.click(screen.getByRole('button', { name: 'Beta chat' }));
  await screen.findByText('Context for chat-b');
  expect(folderNames()).toEqual(['Project B', 'Project A']);

  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Run task in B' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
  expect(folderNames()).toEqual(['Project B', 'Project A']);
  expect(document.querySelector('.codex-chat-btn [data-running-indicator="orbit"]')).toBeInTheDocument();

  await act(async () => { releaseSend(); });
  await waitFor(() => expect(document.querySelector('[data-running-indicator]')).toBeNull());
});

it('opens the active workspace in the preferred detected editor on Ctrl+O', async () => {
  localStorage.setItem('lmcode.preferredEditor.v1', 'zed');
  mocks.detectEditors.mockResolvedValue([
    { id: 'vscode', name: 'VS Code', iconId: 'vscode' },
    { id: 'zed', name: 'Zed', iconId: 'zed' },
  ]);
  mocks.workspaceIndex.mockResolvedValue({
    projects: [{ id: 'proj-a', name: 'Project A', path: 'C:/proj-a' }],
    tasks: { chat: { projectId: 'proj-a', archived: false, pinned: false } },
    lastProjectId: 'proj-a',
  });

  render(<App />);
  await screen.findByRole('button', { name: 'Saved chat' });

  fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
  await waitFor(() => expect(mocks.openInEditor).toHaveBeenCalledWith('zed', 'C:/proj-a', 'C:/proj-a'));
});

it('previews mentioned files, opens them in the right-side panel and forks a conversation from a finished assistant message', async ({ onTestFinished }) => {
  // jsdom has no text geometry. CodeMirror measures ranges on the next animation frame.
  if (!Range.prototype.getClientRects) {
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Range.prototype, 'getClientRects');
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    });
  }
  mocks.workspaceIndex.mockResolvedValue({
    projects: [{ id: 'proj-a', name: 'Project A', path: '/repo' }],
    tasks: { chat: { projectId: 'proj-a', archived: false, pinned: false } },
    lastProjectId: 'proj-a',
  });
  mocks.messages.mockImplementation(async (id: string) => {
    if (id === 'fork-1') {
      return [
        { id: 'f-u1', conversationId: 'fork-1', role: 'user', content: 'Inspect Chat.test.tsx', reasoning: '', status: 'complete', createdAt: 1 },
        { id: 'f-a1', conversationId: 'fork-1', role: 'assistant', content: 'Forked answer ready.', reasoning: '', status: 'complete', createdAt: 2 },
      ];
    }
    return [
      { id: 'u1', conversationId: 'chat', role: 'user', content: 'Inspect Chat.test.tsx', reasoning: '', status: 'complete', createdAt: 1 },
      { id: 'a1', conversationId: 'chat', role: 'assistant', content: 'Checked [Chat.test.tsx](file:///repo/src/components/Chat.test.tsx#L7).', reasoning: '', status: 'complete', createdAt: 2 },
    ];
  });
  mocks.forkConversation.mockResolvedValue({
    conversation: { id: 'fork-1', title: 'Fork of Saved chat', updatedAt: 10 },
    workspace: {
      projects: [{ id: 'proj-a', name: 'Project A', path: '/repo' }],
      tasks: {
        chat: { projectId: 'proj-a', archived: false, pinned: false },
        'fork-1': { projectId: 'proj-a', archived: false, pinned: false },
      },
      lastProjectId: 'proj-a',
    },
  });

  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
  const fileLink = await screen.findByRole('button', { name: 'Chat.test.tsx' });
  expect(fileLink.querySelector('[data-file-icon="react-test"]')).not.toBeNull();
  await userEvent.click(fileLink);
  expect(await screen.findByRole('dialog', { name: 'File preview' })).toHaveTextContent('Chat.test.tsx:7');
  await userEvent.click(screen.getByRole('button', { name: 'Open in editor' }));

  const fileTab = await screen.findByRole('tab', { name: /Chat\.test\.tsx/ });
  expect(fileTab.querySelector('[data-file-icon="react-test"]')).not.toBeNull();
  await waitFor(() => expect(mocks.editorRead).toHaveBeenCalledWith('/repo', 'src/components/Chat.test.tsx'));

  await userEvent.click(screen.getByRole('button', { name: 'Fork thread from here' }));
  await waitFor(() => expect(mocks.forkConversation).toHaveBeenCalledWith('chat', 'a1'));
  expect(await screen.findByText('Forked answer ready.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Fork of Saved chat' })).toBeInTheDocument();
});

describe('threads other than the open page', () => {
  const row = (id: string, role: 'user' | 'assistant', content: string, createdAt: number, status = 'complete') =>
    ({ id, conversationId: 'chat', role, content, reasoning: '', status, createdAt }) as Message;
  async function palette(query: string) {
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true });
    fireEvent.change(await screen.findByRole('combobox', { name: 'Search commands', hidden: true }), { target: { value: query } });
  }

  it('sends from an old search result against the newest messages, and keeps a rejected draft', async () => {
    // jsdom has no layout. Revealing the bookmarked message needs this.
    Element.prototype.scrollIntoView ??= () => {};
    // Bookmarks are cached per thread, so this one has an ID of its own.
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, ...readyApi, conversations: [{ id: 'history', title: 'Long thread', updatedAt: 0 }] });
    localStorage.setItem('lmcode:bookmarks:history', JSON.stringify([{ id: 'u1', name: 'Old place' }]));
    const old = [row('u1', 'user', 'again', 1), row('a1', 'assistant', 'Old reply', 2)].map(item => ({ ...item, conversationId: 'history' }));
    const newest = [row('u9', 'user', 'again', 9), row('a9', 'assistant', 'Newest reply', 10)].map(item => ({ ...item, conversationId: 'history' }));
    mocks.paged.read = vi.fn(async (_id: string, _before?: string, anchor?: string) => anchor
      ? { messages: old, presentations: [], hasMore: false, hasNewer: true, firstPrompt: 'again' }
      : { messages: newest, presentations: [], hasMore: true, hasNewer: false, firstPrompt: 'again' });
    mocks.messages.mockResolvedValue([...old, ...newest]);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Long thread' }));
    await screen.findByText('Newest reply');
    await palette('Old place');
    fireEvent.click(await screen.findByRole('button', { name: /Old place/, hidden: true }));
    await screen.findByText('Old reply');
    expect(screen.queryByText('Newest reply')).toBeNull();

    // The same words were sent before, on a page that was not loaded.
    mocks.sendMessage.mockRejectedValueOnce(new Error('Provider rejected the request'));
    const box = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('again'));
    expect(await screen.findByText('Newest reply')).toBeInTheDocument();
  });

  it('adds excerpts without loading the other thread, and never offers one from Trash', async () => {
    const thread = (id: string, title: string) => ({ id, title, updatedAt: 0 });
    mocks.bootstrap.mockResolvedValue({ ...baseBootstrap, conversations: [thread('chat', 'Saved chat'), thread('other', 'Release notes'), thread('gone', 'Release secrets')] });
    mocks.workspaceIndex.mockResolvedValue({ projects: [], tasks: { gone: { projectId: null, archived: true, pinned: false, trashedAt: 5 } } });
    mocks.conversationExcerpts.mockResolvedValue([{ role: 'user', content: 'What shipped?' }, { role: 'assistant', content: 'Find in thread.' }]);
    await openChat();
    await palette('release');
    expect(await screen.findByRole('button', { name: /Add excerpts from “Release notes”/, hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release secrets/, hidden: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Add excerpts from “Release notes”/, hidden: true }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toContain('What shipped?'));
    expect(mocks.conversationExcerpts).toHaveBeenCalledWith('other');
    expect(mocks.messages).not.toHaveBeenCalledWith('other');
  });

  it('keeps the original attachments when an earlier prompt is edited in a new thread', async () => {
    const content = JSON.stringify({ kind: 'lmcode-attachments-v1', text: 'Read this', attachments: [{ name: 'spec.pdf', content: '', mediaUrl: 'data:application/pdf;base64,JVBERi0x' }] });
    const before = [row('u1', 'user', 'Hello', 1), row('a1', 'assistant', 'Hi there', 2)];
    mocks.messages.mockImplementation(async (id: string) => id === 'copy' ? before : [...before, row('u2', 'user', content, 3), row('a2', 'assistant', 'Read it', 4)]);
    mocks.forkConversation.mockResolvedValue({ conversation: { id: 'copy', title: 'Copy', updatedAt: 1 }, workspace: { projects: [], tasks: {} } });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Saved chat' }));
    await screen.findByText('Read it');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit in a new thread' })[1]);
    await waitFor(() => expect(mocks.forkConversation).toHaveBeenCalledWith('chat', 'a1'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Read this'));
    expect(within(screen.getByLabelText('Attached files')).getByText('spec.pdf')).toBeInTheDocument();
  });
});
