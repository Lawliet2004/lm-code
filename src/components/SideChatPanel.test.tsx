import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent, HarnessDetectionStatus, ProviderConnection } from '../lib/types';
import { SideChatPanel, type SideChatHandle } from './SideChatPanel';

const mocks = vi.hoisted(() => ({
  createConversation: vi.fn(),
  saveTaskMeta: vi.fn(),
  saveConversationTools: vi.fn(),
  saveConversationModel: vi.fn(),
  setConversationHarness: vi.fn(),
  sendMessage: vi.fn(),
  messages: vi.fn(),
  cancelGeneration: vi.fn(),
  deleteConversation: vi.fn(),
  resolveToolApproval: vi.fn(),
  resolveAskUser: vi.fn(),
  resolveMcpInput: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    createConversation: mocks.createConversation,
    saveTaskMeta: mocks.saveTaskMeta,
    saveConversationTools: mocks.saveConversationTools,
    saveConversationModel: mocks.saveConversationModel,
    setConversationHarness: mocks.setConversationHarness,
    sendMessage: mocks.sendMessage,
    messages: mocks.messages,
    cancelGeneration: mocks.cancelGeneration,
    deleteConversation: mocks.deleteConversation,
    resolveToolApproval: mocks.resolveToolApproval,
    resolveAskUser: mocks.resolveAskUser,
    resolveMcpInput: mocks.resolveMcpInput,
  },
}));

describe('SideChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createConversation.mockResolvedValue({
      id: 'side-conv-1',
      title: 'New conversation',
      updatedAt: 1,
      providerId: null,
      modelId: null,
      providerSelectionRequired: false,
    });
    mocks.saveTaskMeta.mockResolvedValue({ projects: [], tasks: {} });
    mocks.saveConversationTools.mockResolvedValue(undefined);
    mocks.saveConversationModel.mockResolvedValue(undefined);
    mocks.setConversationHarness.mockResolvedValue(undefined);
    mocks.cancelGeneration.mockResolvedValue(undefined);
    mocks.deleteConversation.mockResolvedValue(undefined);
  });

  it('creates a sideChat conversation, streams replies, and supports reset and promotion', async () => {
    const user = userEvent.setup();
    let emit: ((event: ChatEvent) => void) | null = null;
    let resolveSend!: () => void;
    mocks.sendMessage.mockImplementation(
      (_id: string, _content: string, onEvent: (event: ChatEvent) => void) => {
        emit = onEvent;
        return new Promise<void>(resolve => {
          resolveSend = resolve;
        });
      },
    );
    mocks.messages.mockResolvedValue([
      { id: 'u1', conversationId: 'side-conv-1', role: 'user', content: 'Explain closures', reasoning: '', status: 'complete', createdAt: 1 },
      { id: 'a1', conversationId: 'side-conv-1', role: 'assistant', content: 'A closure captures outer scope.', reasoning: 'Recall JS lexical scope', status: 'complete', createdAt: 2 },
    ]);

    const onTitleChange = vi.fn();
    const onPromoteConversation = vi.fn().mockResolvedValue(undefined);
    const onCloseSelf = vi.fn();

    render(
      <SideChatPanel
        tabKey="sidechat-1"
        active
        onTitleChange={onTitleChange}
        onCloseSelf={onCloseSelf}
        context={{
          ready: true,
          modelLabel: 'OpenAI · gpt-4o',
          projectId: 'proj-1',
          agentForNewChat: () => ({ harness: 'lmcode' }),
          onPromoteConversation,
        }}
      />,
    );

    expect(screen.getByText('OpenAI · gpt-4o')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Side chat' })).toBeInTheDocument();

    const input = screen.getByRole('textbox', { name: 'Side chat message' });
    await user.type(input, 'Explain closures{Enter}');

    await waitFor(() => expect(mocks.createConversation).toHaveBeenCalledWith('proj-1', { harness: 'lmcode' }));
    expect(mocks.saveTaskMeta).toHaveBeenCalledWith('side-conv-1', {
      projectId: 'proj-1',
      archived: false,
      pinned: false,
      sideChat: true,
    });
    expect(onTitleChange).toHaveBeenCalledWith('Explain closures');

    await waitFor(() => expect(emit).not.toBeNull());
    act(() => {
      emit!({ messageId: 'a1', content: '', reasoning: '', activity: 'Thinking…' });
    });
    expect(screen.getByRole('status').querySelectorAll('.thinking-indicator svg path')).toHaveLength(2);
    act(() => {
      emit!({ messageId: 'a1', content: '', reasoning: 'Recall JS lexical scope', activity: 'Thinking…' });
    });
    expect((await screen.findByLabelText('Thinking')).querySelector('.thinking-indicator')).toBeInTheDocument();
    expect(document.querySelectorAll('.thinking-indicator')).toHaveLength(1);
    act(() => {
      emit!({ messageId: 'a1', content: 'A closure captures ', reasoning: '', activity: 'Streaming response…' });
    });
    expect(await screen.findByText('A closure captures')).toBeInTheDocument();
    expect(document.querySelector('.thinking-indicator')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument();

    await act(async () => {
      resolveSend();
    });

    await waitFor(() => expect(screen.getByText('A closure captures outer scope.')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Open in main chat' }));
    await waitFor(() => expect(onPromoteConversation).toHaveBeenCalledWith('side-conv-1'));
    expect(onCloseSelf).toHaveBeenCalled();
  });

  it('cancels an active stream on Escape and deletes unpromoted conversation on cleanup', async () => {
    const user = userEvent.setup();
    let resolveSend!: () => void;
    mocks.sendMessage.mockImplementation(
      () => new Promise<void>(resolve => { resolveSend = resolve; }),
    );
    mocks.messages.mockResolvedValue([]);

    const handleRef: { current: SideChatHandle | null } = { current: null };
    render(
      <SideChatPanel
        tabKey="sidechat-2"
        active
        register={h => { handleRef.current = h; }}
        context={{ ready: true, projectId: null }}
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Side chat message' });
    await user.type(input, 'Test interrupt');
    await user.click(screen.getByRole('button', { name: 'Send side chat message' }));

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
    expect(handleRef.current?.generating()).toBe(true);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(mocks.cancelGeneration).toHaveBeenCalledWith('side-conv-1');

    await act(async () => { resolveSend(); });
    await waitFor(() => expect(handleRef.current?.generating()).toBe(false));

    await act(async () => { await handleRef.current?.cleanup(); });
    expect(mocks.deleteConversation).toHaveBeenCalledWith('side-conv-1');
  });

  it('shows tool steps with the same rows as the main chat', async () => {
    const user = userEvent.setup();
    mocks.sendMessage.mockResolvedValue(undefined);
    const base = { conversationId: 'side-conv-1', reasoning: '', status: 'complete' as const };
    mocks.messages.mockResolvedValue([
      { ...base, id: 'u1', role: 'user', content: 'Fix it', createdAt: 1 },
      { ...base, id: 't1', role: 'tool', createdAt: 2, content: JSON.stringify({
        request: { name: 'workspace_edit_file', connector: 'Workspace', arguments: { path: 'src/a.ts' } },
        result: { path: 'src/a.ts', diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n' },
      }) },
      { ...base, id: 'a1', role: 'assistant', content: 'Fixed.', createdAt: 3 },
    ]);
    const { container } = render(<SideChatPanel tabKey="t" active context={{ ready: true, modelLabel: 'Test' }} />);
    await user.type(screen.getByRole('textbox', { name: 'Side chat message' }), 'Fix it{Enter}');
    expect(await screen.findByText('Fixed.')).toBeVisible();
    // Finished work folds behind one line, as it does in the main thread.
    await user.click(screen.getByRole('button', { name: /^Worked · 1 step/ }));
    const row = container.querySelector('.chat-transcript .activity-feed .command-run-card > summary')!;
    expect(row).toHaveTextContent('a.ts');
    expect(row).not.toHaveTextContent('workspace_edit_file');
    await user.click(row);
    expect(container.querySelector('.diff-line.add')).toHaveTextContent('new');
  });

  it('keeps the answer below the steps that led to it, live and once saved', async () => {
    const user = userEvent.setup();
    let emit: ((event: ChatEvent) => void) | null = null;
    let resolveSend!: () => void;
    mocks.sendMessage.mockImplementation((_id: string, _content: string, onEvent: (event: ChatEvent) => void) => {
      emit = onEvent;
      return new Promise<void>(resolve => { resolveSend = resolve; });
    });
    const context = { ready: true, modelLabel: 'Test', onBringBack: vi.fn() };
    const { container } = render(<SideChatPanel tabKey="t" active context={context} />);
    await user.type(screen.getByRole('textbox', { name: 'Side chat message' }), 'Why?{Enter}');
    await waitFor(() => expect(emit).not.toBeNull());
    const reply = { messageId: 'a1', reasoning: '', runId: 'run', stepId: 'one' };
    const stream = (toolStream: Partial<NonNullable<ChatEvent['toolStream']>>) => emit!({ ...reply, content: '',
      toolStream: { toolCallId: 'c1', toolName: 'read_file', ...toolStream } as NonNullable<ChatEvent['toolStream']> });
    act(() => { emit!({ ...reply, content: 'I will read it first.' }); });
    act(() => { stream({ type: 'started', arguments: { path: 'src/a.ts' } } as never); });
    act(() => { stream({ type: 'finished', exitCode: null, durationMs: 1 } as never); });
    act(() => { emit!({ ...reply, stepId: 'two', content: '\n\nIt is a constant.' }); });
    const order = () => [...container.querySelectorAll('.sidechat-messages .message-assistant, .sidechat-messages .activity-row')]
      .map(element => element.textContent).filter(Boolean);
    await waitFor(() => expect(order()).toEqual(['I will read it first.', expect.stringContaining('src/a.ts'), 'It is a constant.']));

    const base = { conversationId: 'side-conv-1', reasoning: '', status: 'complete' as const };
    // The backend saves the steps after the answer they belong to.
    mocks.messages.mockResolvedValue([
      { ...base, id: 'u1', role: 'user', content: 'Why?', createdAt: 1 },
      { ...base, id: 'a1', role: 'assistant', content: 'I will read it first.\n\nIt is a constant.', createdAt: 2 },
      { ...base, id: 't1', role: 'tool', createdAt: 3, content: JSON.stringify({ request: { name: 'read_file', connector: 'Workspace', callId: 'c1', runId: 'run', arguments: { path: 'src/a.ts' } }, result: { content: 'a', path: 'src/a.ts' } }) },
    ]);
    await act(async () => { resolveSend(); });
    const work = await screen.findByRole('button', { name: /^Worked/ });
    expect(work.compareDocumentPosition(screen.getByText('It is a constant.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add last answer to main draft' }));
    expect(context.onBringBack).toHaveBeenCalledWith('I will read it first.\n\nIt is a constant.');
  });

  it('shows a model notice when not ready and disables sending', () => {
    const onConfigureModel = vi.fn();
    render(
      <SideChatPanel
        tabKey="sidechat-3"
        active
        context={{ ready: false, onConfigureModel }}
      />,
    );

    expect(screen.getByText('Choose a connected agent or API model to chat.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send side chat message' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
    expect(onConfigureModel).toHaveBeenCalled();
  });

  it('lets side chat pick its own model and thinking level independently before and after sending', async () => {
    const user = userEvent.setup();
    mocks.sendMessage.mockResolvedValue(undefined);
    mocks.messages.mockResolvedValue([
      { id: 'u1', conversationId: 'side-conv-1', role: 'user', content: 'Compare designs', reasoning: '', status: 'complete', createdAt: 1 },
      { id: 'a1', conversationId: 'side-conv-1', role: 'assistant', content: 'Done.', reasoning: '', status: 'complete', createdAt: 2 },
    ]);

    const harnesses: HarnessDetectionStatus[] = [
      {
        id: 'codex',
        driver: 'codex',
        name: 'ChatGPT',
        installed: true,
        resolvedPath: '/usr/bin/codex',
        version: '0.174.0',
        authDetected: true,
        connected: true,
        authLabel: 'ChatGPT Plus',
        authHint: 'ChatGPT Plus',
        protocol: 'App Server',
        safetyNote: '',
        enabled: true,
        isDefault: true,
        models: [
          {
            id: 'gpt-6-luna',
            name: 'GPT-6-Luna',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
          },
        ],
        supportedModes: ['default'],
        error: null,
      },
      {
        id: 'antigravity',
        driver: 'antigravity',
        name: 'Antigravity',
        installed: true,
        resolvedPath: '/usr/bin/agy',
        version: '1.5.24',
        authDetected: true,
        connected: true,
        authLabel: 'Google AI Pro',
        authHint: 'Google AI Pro',
        protocol: 'ACP',
        safetyNote: '',
        enabled: true,
        isDefault: false,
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
        supportedModes: ['default'],
        error: null,
      },
    ];

    const apiProviders: ProviderConnection[] = [
      {
        id: 'prov-openai',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        apiFormat: 'openai-chat-completions',
        hasApiKey: true,
        verified: true,
        lastTestedAt: 1,
        models: [{ id: 'gpt-4o', contextLength: 128000, maxOutputTokens: 16384, toolSupport: 'supported' }],
      },
    ];

    render(
      <SideChatPanel
        tabKey="sidechat-model-switch"
        active
        context={{
          ready: true,
          modelLabel: 'ChatGPT · GPT-6-Luna',
          projectId: 'proj-1',
          activeHarness: 'codex',
          connectorIds: ['api-only'],
          connectorTools: [{ connectorId: 'api-only', toolName: 'lookup' }],
          activeHarnessModel: 'gpt-6-luna',
          activeHarnessEffort: 'medium',
          externalHarnesses: harnesses,
          externalHarnessConfig: { defaultHarness: 'codex', connectors: {}, favorites: [] },
          providers: apiProviders,
          agentForNewChat: () => ({ harness: 'codex', model: 'gpt-6-luna', reasoningEffort: 'medium' }),
        }}
      />,
    );

    // Open side chat model picker and switch to Antigravity Gemini 4 Hydrogen
    await user.click(screen.getByRole('button', { name: 'Side chat model: ChatGPT · GPT-6-Luna' }));
    const dialog = screen.getByRole('dialog', { name: 'Select model' });
    await user.click(within(dialog).getByRole('button', { name: /^Antigravity/ }));
    await user.click(within(dialog).getByRole('button', { name: /^Gemini 4 Hydrogen/ }));

    // Side chat pill now shows 4 Hydrogen High
    const updatedTrigger = screen.getByRole('button', { name: 'Side chat model: Antigravity · Gemini 4 Hydrogen' });
    expect(updatedTrigger).toHaveTextContent('4 Hydrogen');
    expect(updatedTrigger).toHaveTextContent('High');

    // Sending uses the side chat's chosen Antigravity model (not main chat's ChatGPT)
    await user.type(screen.getByRole('textbox', { name: 'Side chat message' }), 'Compare designs{Enter}');
    await waitFor(() =>
      expect(mocks.createConversation).toHaveBeenCalledWith('proj-1', {
        harness: 'antigravity',
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'high',
        approvalMode: undefined,
      }),
    );

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalled());
    expect(mocks.saveConversationTools).not.toHaveBeenCalled();
    expect(mocks.sendMessage.mock.lastCall?.slice(3, 5)).toEqual([[], []]);
    expect(mocks.sendMessage.mock.lastCall?.[10]).toBe('antigravity');

    // After conversation exists, changing thinking level updates this side chat's harness directly
    await user.click(updatedTrigger);
    const thinking = screen.getByRole('listbox', { name: 'Thinking level' });
    await user.click(within(thinking).getByRole('option', { name: 'Extra' }));
    await waitFor(() =>
      expect(mocks.setConversationHarness).toHaveBeenCalledWith('side-conv-1', 'antigravity', {
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'xhigh',
      }),
    );

    // Switching to an API model persists both lmcode harness and conversation model
    const openDialog = screen.getByRole('dialog', { name: 'Select model' });
    await user.click(within(openDialog).getByRole('button', { name: /^OpenAI/ }));
    await user.click(within(openDialog).getByRole('button', { name: /^gpt-4o/ }));
    await waitFor(() =>
      expect(mocks.setConversationHarness).toHaveBeenCalledWith('side-conv-1', 'lmcode', {
        model: '',
        reasoningEffort: '',
      }),
    );
    expect(mocks.saveConversationModel).toHaveBeenCalledWith('side-conv-1', {
      providerId: 'prov-openai',
      modelId: 'gpt-4o',
    });
  });
});
