import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chat } from './Chat';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { draftPlace, forgetPlace, plannedPlace } from '../lib/newThreadPlace';
import type { Message, ProviderConnection } from '../lib/types';

const apiMocks = vi.hoisted(() => ({
  getPresentationMode: vi.fn(async () => ({defaultMode:'auto',overrideMode:null,effectiveMode:'auto'})),
  setPresentationMode: vi.fn(async () => {}),
  stashPrompt: vi.fn(),
  listStashedPrompts: vi.fn(),
  readStashedPrompt: vi.fn(),
  deleteStashedPrompt: vi.fn(),
  getArtifact: vi.fn(),
  contextPreflight: vi.fn(),
  compactConversation: vi.fn(),
  getTodos: vi.fn<() => Promise<any[]>>(async () => []),
  getSessionEvents: vi.fn<() => Promise<any[]>>(async () => []),
  readClipboardImage: vi.fn<() => Promise<any>>(async () => null),
  findInConversation: vi.fn<(id: string, query: string) => Promise<any[]>>(async () => []),
  workspaceGitAction: vi.fn<() => Promise<any>>(async () => ({ repository: false, branch: '', branches: [], upstream: null, status: '', diff: '', files: [] })),
}));
vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    stashPrompt: apiMocks.stashPrompt,
    listStashedPrompts: apiMocks.listStashedPrompts,
    readStashedPrompt: apiMocks.readStashedPrompt,
    deleteStashedPrompt: apiMocks.deleteStashedPrompt,
    listInstalledModels: async () => [],
    compactionStatus: async () => ({ keepLast: 10, checkpoint: null }),
    getPresentationMode: apiMocks.getPresentationMode,
    setPresentationMode: apiMocks.setPresentationMode,
    getArtifact: apiMocks.getArtifact,
    findInConversation: apiMocks.findInConversation,
    contextPreflight: apiMocks.contextPreflight,
    compactConversation: apiMocks.compactConversation,
    getTodos: apiMocks.getTodos,
    getSessionEvents: apiMocks.getSessionEvents,
    readClipboardImage: apiMocks.readClipboardImage,
    workspaceGitAction: apiMocks.workspaceGitAction,
  },
}));

afterEach(() => {
  apiMocks.stashPrompt.mockReset();
  apiMocks.listStashedPrompts.mockReset();
  apiMocks.readStashedPrompt.mockReset();
  apiMocks.deleteStashedPrompt.mockReset();
  apiMocks.setPresentationMode.mockReset();
  apiMocks.setPresentationMode.mockResolvedValue(undefined);
  apiMocks.getTodos.mockReset();
  apiMocks.getTodos.mockResolvedValue([]);
  apiMocks.getSessionEvents.mockReset();
  apiMocks.getSessionEvents.mockResolvedValue([]);
  apiMocks.contextPreflight.mockReset();
  apiMocks.contextPreflight.mockResolvedValue({ available: false });
  apiMocks.compactConversation.mockReset();
  apiMocks.compactConversation.mockResolvedValue({ note: '', checkpoint: null });
  apiMocks.readClipboardImage.mockReset();
  apiMocks.readClipboardImage.mockResolvedValue(null);
  apiMocks.workspaceGitAction.mockReset();
  apiMocks.workspaceGitAction.mockResolvedValue({ repository: false, branch: '', branches: [], upstream: null, status: '', diff: '', files: [] });
});

const props = { generating: false, ready: true, loading: false, onSend: vi.fn(), onCancel: vi.fn(), onConfigure: vi.fn() };
describe('audit regressions', () => {
  it('mounts the latest page and reveals older turns for jumps, paging and search', async () => {
    const messages: Message[] = Array.from({ length: 70 }, (_, n) => ({
      id: 'row-' + n, conversationId: 'long', role: 'user', content: 'Prompt ' + n,
      reasoning: '', status: 'complete', createdAt: n,
    }));
    const { container, rerender } = render(<Chat {...props} conversationKey="long" messages={messages} />);
    await screen.findByText('Prompt 69');
    expect(container.querySelectorAll('.message-user').length).toBeLessThan(20);
    expect(container.querySelector('[data-message-id="row-69"]')).toBeInTheDocument();
    expect(container.querySelector('[data-message-id="row-10"]')).toBeNull();
    const original = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = vi.fn();
    try {
      fireEvent.click(screen.getByLabelText('Turn 6 of 70, Prompt 5'));
      expect(document.activeElement).toHaveTextContent('Prompt 5');
      expect(container.querySelectorAll('.message-user').length).toBeLessThan(20);
      expect(container.querySelector('[data-message-id="row-69"]')).toBeInTheDocument();
      fireEvent.click(screen.getByText(/Show earlier messages/));
      expect(container.querySelector('[data-message-id="row-0"]')).toBeInTheDocument();
      expect(container.querySelectorAll('.message-user').length).toBeLessThan(20);
      rerender(<Chat {...props} conversationKey="another" messages={messages} searchHit="row-2" />);
      expect(container.querySelector('[data-message-id="row-2"]')).toBeInTheDocument();
      expect(container.querySelectorAll('.message-user').length).toBeLessThan(20);
    } finally { HTMLElement.prototype.scrollTo = original; }
    await act(async () => {});
  });

  it.each([false, true])('has no response-mode selector (existing conversation: %s)', async existing => {
    const send = vi.fn();
    const { container } = render(<Chat {...props} onSend={send} conversationKey={existing ? 'owned' : 'new'} messages={existing ? [{id:'m',conversationId:'owned',role:'assistant',content:'Ready',reasoning:'',status:'complete',createdAt:1}] : []} draft="Question" />);
    await act(async () => {});
    expect(screen.queryByRole('combobox', { name: 'Response mode' })).not.toBeInTheDocument();
    expect(container.querySelector('.presentation-mode')).toBeNull();
    expect(screen.queryByRole('option', { name: /Default \(auto\)/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(send).toHaveBeenCalledWith('Question');
    expect(apiMocks.setPresentationMode).not.toHaveBeenCalled();
  });

  it('sends connected-agent prompts without running the local model preflight', async () => {
    const send = vi.fn(async () => {});
    render(<Chat {...props} messages={[]} draft="Inspect this project" activeHarness="codex-work" onSend={send} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
    expect(send).toHaveBeenCalledWith('Inspect this project');
    expect(apiMocks.contextPreflight).not.toHaveBeenCalled();
  });

  it('counts the composed attachment payload, refreshes on model change, and ignores stale preflight responses', async () => {
    vi.useFakeTimers();
    try {
      let resolveOld!: (value: unknown) => void;
      apiMocks.contextPreflight.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
        .mockResolvedValue({ available: false });
      const attachments = { new: [{ id: 'a', name: 'large.txt', size: 6, content: 'secret attachment text' }] };
      const { rerender } = render(<Chat {...props} messages={[]} draft="Read this" attachmentDrafts={attachments} modelIdentity="first" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(apiMocks.contextPreflight.mock.calls[apiMocks.contextPreflight.mock.calls.length - 1]?.[1]).toContain('secret attachment text');
      rerender(<Chat {...props} messages={[]} draft="Read this" attachmentDrafts={attachments} modelIdentity="second" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(apiMocks.contextPreflight).toHaveBeenCalledTimes(2);
      await act(async () => { resolveOld({ available: true, breakdown: { overflow: 'Stale overflow' } }); });
      expect(screen.queryByText('Stale overflow')).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
  it('dismisses the model picker with Escape and outside pointer and restores keyboard focus', () => {
    render(<Chat {...props} messages={[]} providers={[]} onSelectModel={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Choose a model' });
    fireEvent.click(trigger);
    expect(screen.getByRole('searchbox', { name: 'Search models or providers' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Select model' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Select model' })).not.toBeInTheDocument();
  });
  it('queues attached images with Ctrl+Enter and steers with Enter by default', () => {
    const follow = vi.fn();
    const imageUrl = 'data:image/png;base64,aGVsbG8=';
    render(<Chat {...props} messages={[]} generating draft="Inspect" onFollowUp={follow}
      attachmentDrafts={{ new: [{ id: 'img', name: 'test.png', imageUrl, content: '', size: 5 }] }} />);
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(follow.mock.calls[0][1]).toBe(false);
    expect(JSON.parse(follow.mock.calls[0][0]).attachments[0].imageUrl).toBe(imageUrl);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(follow.mock.calls[1][1]).toBe(true);
  });

  it('shows only Stop while generating and clicking it cancels once', () => {
    const onCancel = vi.fn();
    render(<Chat {...props} onCancel={onCancel} messages={[]} generating />);
    expect(screen.queryByRole('button', { name: 'Pause response' })).not.toBeInTheDocument();
    const stops = screen.getAllByRole('button', { name: 'Stop response' });
    expect(stops).toHaveLength(1);
    fireEvent.click(stops[0]);
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
describe('home composer surface', () => {
  it('keeps secondary actions in the plus menu and preserves existing drafts', () => {
    const onSend = vi.fn();
    const live = vi.fn();
    render(<Chat {...props} messages={[]} projectPath="/work" onSend={onSend} onLiveVoice={live} />);
    const trigger = screen.getByRole('button', { name: 'Add files and tools' });
    const input = screen.getByRole('textbox', { name: 'Message' });
    expect(screen.queryByRole('button', { name: 'Live voice' })).toBeNull();
    fireEvent.click(trigger);
    const add = screen.getByRole('button', { name: 'Add files' });
    expect(add).toHaveFocus();
    fireEvent.keyDown(add, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
    expect(live).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: 'Check' } });
    fireEvent.click(trigger);
    expect(screen.queryByRole('button', { name: 'Commands' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mention a file or thread' }));
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Check @');
    expect(screen.queryByRole('dialog', { name: 'Files and tools' })).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });
  it('keeps the project in the footer and permissions immediately before the model', () => {
    const { container } = render(
      <Chat
        {...props}
        messages={[]}
        projectName="My project"
        projectPath="/work/my-project"
        composerPermissions={<button type="button">Permissions</button>}
      />,
    );
    const metaBar = container.querySelector('.composer-meta-bar');
    expect(metaBar).toHaveAttribute('data-has-workspace', 'true');
    expect(screen.getByText('My project')).toBeInTheDocument();
    expect(container.querySelector('.composer-meta-item')).toHaveAttribute('title', '/work/my-project');
    expect(screen.queryByRole('button', { name: 'Model settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Permissions' }).nextElementSibling).toHaveClass('composer-model-group');
  });
  it('removes the context tray while working inside a conversation and keeps plan mode in transcript status', () => {
    const msg: Message = { id: 'm1', conversationId: 'c1', role: 'user', content: 'Inspect files', reasoning: '', status: 'complete', createdAt: 1 };
    const { container, rerender } = render(
      <Chat
        {...props}
        conversationKey="c1"
        messages={[msg]}
        projectName="agent test"
        planMode
        composerPermissions={<button type="button">Permissions</button>}
      />,
    );
    expect(container.querySelector('.composer-meta-bar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Model settings' })).not.toBeInTheDocument();
    expect(container.querySelector('.composer-footer-bar-compact')).toBeNull();
    expect(screen.getByRole('button', { name: 'Permissions' }).nextElementSibling).toHaveClass('composer-model-group');
    expect(within(screen.getByRole('contentinfo', { name: 'Transcript status' })).getByText('Plan before acting')).toBeInTheDocument();

    rerender(<Chat {...props} conversationKey="new" messages={[]} generating projectName="agent test" />);
    expect(container.querySelector('.composer-meta-bar')).toBeNull();

    rerender(<Chat {...props} conversationKey="c1" messages={[]} projectName="agent test" />);
    expect(container.querySelector('.composer-meta-bar')).toBeNull();
  });

  it('asks where a new thread works until it starts, and starts it on the chosen branch', async () => {
    apiMocks.workspaceGitAction.mockResolvedValue({ repository: true, branch: 'main', branches: ['main', 'feature/ui'], upstream: 'origin/main' });
    const place = { projectName: 'lm-code', projectPath: '/work/lm-code', projects: [{ id: 'p1', name: 'lm-code', path: '/work/lm-code' }], draftProjectId: 'p1' };
    const { container, rerender } = render(<Chat {...props} {...place} conversationKey="new" messages={[]} />);
    const where = await screen.findByRole('combobox', { name: 'Where this thread works' });
    expect(where).toHaveTextContent('Current checkout');
    expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveTextContent('main');
    expect(apiMocks.workspaceGitAction).toHaveBeenCalledWith('/work/lm-code', { action: 'branchInfo' });

    fireEvent.click(where);
    fireEvent.click(screen.getByRole('option', { name: /New worktree/ }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Start the worktree from' }));
    fireEvent.click(screen.getByRole('option', { name: /feature\/ui/ }));
    expect(plannedPlace(draftPlace('p1'), 'p1')).toEqual({ mode: 'worktree', base: 'feature/ui' });
    forgetPlace(draftPlace('p1'));

    const msg: Message = { id: 'm1', conversationId: 'c1', role: 'user', content: 'Inspect files', reasoning: '', status: 'complete', createdAt: 1 };
    rerender(<Chat {...props} {...place} conversationKey="c1" messages={[msg]} />);
    expect(container.querySelector('.workspace-choice')).toBeNull();
    expect(container.querySelector('.composer-meta-bar')).toBeNull();
    rerender(<Chat {...props} {...place} conversationKey="new" messages={[]} generating />);
    expect(container.querySelector('.composer-footer-bar')).toBeNull();
  });
  it('offers no choice for a folder without a repository', async () => {
    apiMocks.workspaceGitAction.mockRejectedValue(new Error('not a git repository'));
    const { container } = render(<Chat {...props} conversationKey="new" messages={[]} projectName="notes" projectPath="/work/notes" projects={[{ id: 'n', name: 'notes', path: '/work/notes' }]} />);
    await waitFor(() => expect(apiMocks.workspaceGitAction).toHaveBeenCalled());
    expect(container.querySelector('.workspace-choice')).toBeNull();
    expect(container.querySelector('.composer-footer-bar')).not.toBeNull();
  });
});
describe('chat action reporting and submission', () => {
  it('ignores stale branch reads after a newer checkout event', async () => {
    let resolve!: (info: { branch: string }) => void;
    apiMocks.workspaceGitAction.mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ branch: 'new/branch' });
    render(<Chat {...props} conversationKey="new" messages={[]} projectName="repo" projectPath="/repo" draftProjectId="p" />);
    act(() => notifyGitBranchChanged());
    expect(await screen.findByText('new/branch')).toBeVisible();
    await act(async () => resolve({ branch: 'old' }));
    expect(screen.getByText('new/branch')).toBeVisible();
  });
  it('disables saved-request actions while another operation is busy', async () => {
    render(<Chat {...props} messages={[]} pendingTurn={{ id: 'pending', conversationId: 'c1', content: 'Unsent', createdAt: 1 }} recoveryBusy onRecoverPending={vi.fn()} onDiscardPending={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Send saved request' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard saved request' })).toBeDisabled();
  });
  it('labels intermediate commentary as an update and reserves answer actions for the final response', async () => {
    apiMocks.getSessionEvents.mockResolvedValue([{ id: 'event', conversationId: 'c1', runId: 'run', seq: 1, eventType: 'model_response', payload: { content: 'Inspecting.', final: false }, createdAt: 2, ignorable: false }]);
    const messages: Message[] = [
      { id: 'u', conversationId: 'c1', role: 'user', status: 'complete', content: 'Fix it', reasoning: '', createdAt: 1 },
      { id: 'a', conversationId: 'c1', role: 'assistant', status: 'complete', content: 'Inspecting.Fixed.', reasoning: '', createdAt: 3 },
    ];
    render(<Chat {...props} conversationKey="c1" messages={messages} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Work details' }));
    const update = await screen.findByRole('article', { name: 'Assistant update' });
    expect(within(update).queryByText('Update')).toBeNull();
    expect(within(update).getByText('Inspecting.')).toBeVisible();
    expect(within(update).queryByRole('button', { name: 'Copy message' })).not.toBeInTheDocument();
    const answer = screen.getByRole('article', { name: 'assistant message' });
    expect(within(answer).getByText('Fixed.')).toBeVisible();
    expect(within(answer).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  });
  it('shows a journal-backed approval as awaiting rather than a running edit', async () => {
    apiMocks.getSessionEvents.mockResolvedValue([
      { id: 'call', conversationId: 'c1', runId: 'run', stepId: 'step', toolCallId: 'edit', seq: 1, eventType: 'tool_call', payload: { name: 'workspace_edit_file', arguments: { path: 'app.ts' } }, createdAt: 2, ignorable: false },
      { id: 'approval', conversationId: 'c1', runId: 'run', stepId: 'step', seq: 2, eventType: 'item.started', payload: { item: { id: 'item', runId: 'run', round: 0, kind: 'approval', status: 'awaiting', startedAt: 2, payload: { callId: 'edit', stepId: 'step', name: 'workspace_edit_file' } } }, createdAt: 2, ignorable: false },
    ]);
    const messages: Message[] = [
      { id: 'u', conversationId: 'c1', role: 'user', status: 'complete', content: 'Fix it', reasoning: '', createdAt: 1 },
      { id: 'a', conversationId: 'c1', role: 'assistant', status: 'streaming', content: '', reasoning: '', createdAt: 2 },
    ];
    const view = render(<Chat {...props} conversationKey="c1" messages={messages} generating />);
    expect(await screen.findByTestId('status-awaiting')).toBeInTheDocument();
    expect(screen.getByLabelText('Edit app.ts')).toBeInTheDocument();
    expect(screen.queryByTestId('status-running')).not.toBeInTheDocument();
    view.rerender(<Chat {...props} conversationKey="c1" messages={messages} generating={false} />);
    expect(screen.getByTestId('status-interrupted')).toBeInTheDocument();
  });
  it.each([
    { motion: 'reduced', systemReduced: false, expected: 'instant' },
    { motion: 'system', systemReduced: true, expected: 'instant' },
    { motion: 'system', systemReduced: false, expected: 'smooth' },
  ])('jumps to the latest message with $expected scrolling for $motion / OS reduced $systemReduced', async ({ motion, systemReduced, expected }) => {
    const previousMotion = document.documentElement.dataset.motion;
    const previousMatchMedia = window.matchMedia;
    document.documentElement.dataset.motion = motion;
    window.matchMedia = vi.fn(() => ({ matches: systemReduced })) as unknown as typeof window.matchMedia;
    try {
      const message: Message = { id: 'prompt', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 };
      const { container } = render(<Chat {...props} messages={[message]} />);
      const scroller = container.querySelector('.chat-scroll') as HTMLDivElement;
      Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 }, scrollTop: { value: 0, writable: true } });
      scroller.scrollTo = vi.fn();
      fireEvent.scroll(scroller);
      fireEvent.click(await screen.findByRole('button', { name: 'Jump to latest message' }));
      expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: expected });
    } finally {
      window.matchMedia = previousMatchMedia;
      if (previousMotion === undefined) delete document.documentElement.dataset.motion;
      else document.documentElement.dataset.motion = previousMotion;
    }
  });

  it('resume calls the generation control after a paused run', () => {
    const onResume = vi.fn();
    render(<Chat {...props} messages={[]} generating={false} paused onResume={onResume} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume response' }));
    expect(onResume).toHaveBeenCalledOnce();
  });
  it('shows a collapsible plan checklist and hides todo harness cards', async () => {
    apiMocks.getTodos.mockResolvedValue([
      { text: 'Search papers', status: 'completed', updatedAt: 1 },
      { text: 'Open the source', status: 'in_progress', updatedAt: 2 },
    ]);
    const user: Message = { id: 'u', conversationId: 'c1', role: 'user', status: 'complete', content: 'Research this', reasoning: '', createdAt: 1 };
    const todoTool: Message = {
      id: 't', conversationId: 'c1', role: 'tool', status: 'complete', reasoning: '', createdAt: 2,
      content: JSON.stringify({ request: { connector: 'Harness', name: 'todo_write', arguments: { todos: [] } }, result: { saved: 2 } }),
    };
    render(<Chat {...props} conversationKey="c1" messages={[user, todoTool]} generating planMode />);
    const checklist = await screen.findByLabelText('Plan checklist');
    expect(checklist).toHaveTextContent('1 of 2');
    expect(screen.getByText('Search papers')).toBeInTheDocument();
    expect(screen.queryByText('Harness · todo_write')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Plan\s*1 of 2/i }));
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
  it('shows unavailable tools as a notice without blocking ordinary chat', () => {
    render(<Chat {...props} messages={[]} draft="Hello" chatNotice="Unavailable for this reply: parallel-web, deepwiki." />);
    expect(screen.getByRole('status')).toHaveTextContent('parallel-web, deepwiki');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });
  it('shows edit cards when the persisted assistant row precedes its tool results', () => {
    const user: Message = {id:'u',conversationId:'chat',role:'user',status:'complete',content:'Edit styles',reasoning:'',createdAt:1};
    const assistant: Message = {...user,id:'a',role:'assistant',content:'Updated the styles.'};
    const tool: Message = {...user,id:'t',role:'tool',content:JSON.stringify({request:{connector:'Workspace',name:'edit_file',arguments:{path:'styles.css'}},result:{diff:'--- a/styles.css\n+++ b/styles.css\n@@ -1 +1 @@\n-old\n+new'}})};
    render(<Chat {...props} messages={[user,assistant,tool]} />);
    expect(screen.getByRole('button', { name: 'Worked · 1 step' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Edited 1 file')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View changes' })).toBeVisible();
  });
  it('shows send failures before the first message is saved', () => {
    render(<Chat {...props} messages={[]} chatError="Connector parallel-web is not connected." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Connector parallel-web is not connected.');
  });
  it('shows preparation activity before the first message is saved', () => {
    render(<Chat {...props} messages={[]} generating liveActivity={{ activity: 'Preparing request…' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Thinking');
  });
  it('pastes images from clipboard via Ctrl+V', async () => {
    const onSend = vi.fn(async (_content: string) => {});
    render(<Chat {...props} messages={[]} onSend={onSend} />);
    const input = screen.getByLabelText('Message');
    const pngHeader = new Uint8ClampedArray([137, 80, 78, 71, 13, 10, 26, 10]);
    const blob = new Blob([pngHeader], { type: 'image/png' });
    const file = new File([blob], 'pasted.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', {
      value: [file],
      writable: false,
    });
    fireEvent.paste(input, { clipboardData: { files: [file] } });
    await screen.findByRole('button', { name: /Remove pasted\.png/ });
    expect(onSend).not.toHaveBeenCalled();
  });
  it('falls back to native clipboard when paste event has empty clipboardData (WebKitGTK)', async () => {
    const pngBase64 = btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10));
    apiMocks.readClipboardImage.mockResolvedValueOnce({
      name: 'pasted-image.png',
      mimeType: 'image/png',
      base64: pngBase64,
      size: 8,
    });
    render(<Chat {...props} messages={[]} />);
    const input = screen.getByLabelText('Message');
    fireEvent.paste(input, { clipboardData: { files: [], items: [], getData: () => '' } });
    await screen.findByRole('button', { name: 'Remove pasted-image.png' });
    expect(apiMocks.readClipboardImage).toHaveBeenCalledTimes(1);
  });
  it('falls back to native clipboard when WebKitGTK suppresses the paste event on Ctrl+V', async () => {
    const pngBase64 = btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10));
    apiMocks.readClipboardImage.mockResolvedValueOnce({
      name: 'screenshot.png',
      mimeType: 'image/png',
      base64: pngBase64,
      size: 8,
    });
    render(<Chat {...props} messages={[]} />);
    const input = screen.getByLabelText('Message');
    fireEvent.keyDown(input, { key: 'v', ctrlKey: true });
    await screen.findByRole('button', { name: 'Remove screenshot.png' });
    expect(apiMocks.readClipboardImage).toHaveBeenCalledTimes(1);
  });
  it('undoes and redoes a paste over selected text without crossing draft owners', () => {
    const view = render(<Chat {...props} messages={[]} draftOwner="first" />);
    const input = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'hello world' } });
    input.setSelectionRange(6, 11);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'v' });
    fireEvent.input(input, { target: { value: 'hello there' }, inputType: 'insertFromPaste' });
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe('hello world');
    expect([input.selectionStart, input.selectionEnd]).toEqual([6, 11]);
    fireEvent.keyDown(input, { ctrlKey: true, shiftKey: true, key: 'Z' });
    expect(input.value).toBe('hello there');
    view.rerender(<Chat {...props} messages={[]} draftOwner="second" draft="second draft" />);
    fireEvent.keyDown(input, { ctrlKey: true, key: 'z' });
    expect(input.value).toBe('second draft');
  });
  it('does not hijack normal plain-text paste', async () => {
    render(<Chat {...props} messages={[]} />);
    const input = screen.getByLabelText('Message');
    fireEvent.keyDown(input, { key: 'v', ctrlKey: true });
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === 'text/plain' ? 'hello world' : ''),
      },
    });
    await new Promise(resolve => setTimeout(resolve, 70));
    expect(apiMocks.readClipboardImage).not.toHaveBeenCalled();
  });
  it('attaches copied image file URIs via native clipboard instead of pasting raw URI text', async () => {
    const pngBase64 = btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10));
    apiMocks.readClipboardImage.mockResolvedValueOnce({
      name: 'diagram.png',
      mimeType: 'image/png',
      base64: pngBase64,
      size: 8,
    });
    render(<Chat {...props} messages={[]} />);
    const input = screen.getByLabelText('Message');
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) =>
          type === 'text/uri-list' ? 'file:///home/user/diagram.png' : 'file:///home/user/diagram.png',
      },
    });
    await screen.findByRole('button', { name: 'Remove diagram.png' });
    expect(apiMocks.readClipboardImage).toHaveBeenCalledTimes(1);
  });
  it('opens a pasted composer image in the full-screen preview on click and closes on backdrop click', async () => {
    const pngBase64 = btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10));
    apiMocks.readClipboardImage.mockResolvedValueOnce({
      name: 'preview-me.png',
      mimeType: 'image/png',
      base64: pngBase64,
      size: 8,
    });
    render(<Chat {...props} messages={[]} />);
    const input = screen.getByLabelText('Message');
    fireEvent.paste(input, { clipboardData: { files: [], items: [], getData: () => '' } });
    const previewButton = await screen.findByRole('button', { name: 'Preview preview-me.png' });
    fireEvent.click(previewButton);
    expect(await screen.findByRole('button', { name: 'Edit image' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument();
    const stage = document.querySelector('.image-lightbox-stage')!;
    expect(stage).toHaveAttribute('data-zoom-state', 'fit');
    fireEvent.click(document.querySelector('.lightbox-img')!);
    expect(stage).toHaveAttribute('data-zoom-state', 'zoomed');
    fireEvent.click(stage);
    expect(document.querySelector('.image-lightbox-stage')).toBeNull();
  });
  it('attaches file contents and removes chips', async () => {
    const onSend = vi.fn(async (_content: string) => {});
    render(<Chat {...props} messages={[]} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Attach files'), { target: { files: [new File(['hello from disk'], 'note.txt')] } });
    await screen.findByRole('button', { name: 'Remove note.txt' });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0]).toContain('hello from disk');
    expect(screen.queryByRole('button', { name: 'Remove note.txt' })).not.toBeInTheDocument();
  });
  it('retains files after a rejected send and isolates them between conversations', async () => {
    const onSend = vi.fn(async () => { throw new Error('Not accepted'); });
    const { rerender } = render(<Chat {...props} messages={[]} onSend={onSend} conversationKey="a" />);
    fireEvent.change(screen.getByLabelText('Attach files'), { target: { files: [new File(['hello'], 'note.txt')] } });
    await screen.findByRole('button', { name: 'Remove note.txt' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
    expect(screen.getByRole('button', { name: 'Remove note.txt' })).toBeInTheDocument();
    rerender(<Chat {...props} messages={[]} conversationKey="b" />);
    expect(screen.queryByRole('button', { name: 'Remove note.txt' })).not.toBeInTheDocument();
    rerender(<Chat {...props} messages={[]} conversationKey="a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove note.txt' }));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });
  it('renders the recorded local server name with its stable identity', () => {
    const message: Message = { id:'tool', conversationId:'chat', role:'tool', reasoning:'', createdAt:0, status:'complete', content:JSON.stringify({request:{connector:'local-stable-id',localServerName:'Research server',name:'lookup',arguments:{query:'example'},authorization:'user approval decision'},result:{isError:false}}) };
    const { rerender } = render(<Chat {...props} messages={[message]} />);
    const summary = screen.getByLabelText('Used Research server · lookup');
    expect(summary).toHaveTextContent('Used Research server · lookup');
    fireEvent.click(summary);
    fireEvent.click(screen.getByText('Execution details'));
    expect(screen.getByText('local-stable-id')).toBeVisible();
    expect(screen.getByText('Authorization: user approval decision')).toBeVisible();
    // Older audit rows retain their existing label without needing live settings.
    rerender(<Chat {...props} messages={[{...message,content:JSON.stringify({request:{connector:'Legacy',name:'lookup'},result:{}})}]} />);
    expect(screen.getByLabelText('Used Legacy · lookup')).toBeInTheDocument();
  });
  it('renders web search as a searched-the-web card with source chips', () => {
    const message: Message = {
      id: 'search', conversationId: 'chat', role: 'tool', reasoning: '', createdAt: 0, status: 'complete',
      content: JSON.stringify({
        request: { connector: 'Harness', name: 'web_search', arguments: { question: 'fusion yield' }, decision: 'allowed' },
        result: { answer: 'Yield exceeded one.', sources: { S1: { title: 'NIF', url: 'https://example.com/nif' } } },
      }),
    };
    render(<Chat {...props} messages={[message]} />);
    expect(screen.getByText('Searched the web')).toBeInTheDocument();
    expect(screen.getByText('fusion yield')).toBeInTheDocument();
    fireEvent.click(screen.getByText('fusion yield'));
    expect(screen.getByText('1 result')).toBeInTheDocument();
    expect(within(screen.getByTestId('command-run-card')).getByRole('link', { name: 'NIF' })).toHaveAttribute('href', 'https://example.com/nif');
  });
  it('shows a reviewable unified diff for workspace edits', () => {
    const message: Message = { id:'edit', conversationId:'chat', role:'tool', reasoning:'', createdAt:0, status:'complete', content:JSON.stringify({request:{connector:'Workspace',name:'edit_file',arguments:{path:'note.txt'},decision:'allowed'},result:{replacements:1,diff:'--- a/note.txt\n+++ b/note.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n'}}) };
    render(<Chat {...props} messages={[message]} />);
    expect(screen.queryByLabelText('File changes excerpt')).toBeNull();
    fireEvent.click(screen.getAllByText('note.txt')[0]);
    // With nothing to choose between, there are no tabs.
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeNull();
    expect(screen.getByTestId('diff-viewport')).toHaveTextContent('-old');
    expect(screen.getByTestId('diff-viewport')).toHaveTextContent('+new');
    // The row names the file, so the patch header does not repeat it.
    expect(screen.queryByText(/--- a\/note\.txt/, { exact: false })).toBeNull();
  });

  it('uses recorded search matches and labels a partial page as results shown', () => {
    const message: Message = {
      id: 'search-page', conversationId: 'chat', role: 'tool', reasoning: '', createdAt: 0, status: 'complete',
      content: JSON.stringify({
        request: { connector: 'Harness', name: 'workspace_search_content', arguments: { query: 'render' } },
        result: { schemaVersion: 'lmcode.tool-envelope/1', status: 'success', data: {
          matches: [{ path: 'src/App.tsx', line: 24 }, { path: 'src/Chat.tsx', line: 92 }], hasMore: true,
        } },
      }),
    };
    render(<Chat {...props} messages={[message]} />);
    fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
    expect(screen.getByText('2 results shown')).toBeVisible();
    expect(screen.getByText('src/App.tsx:24')).toBeVisible();
    expect(screen.getByText('src/Chat.tsx:92')).toBeVisible();
  });
  it('retries the failed prompt as a new send without changing the draft', async () => {
    const onSend = vi.fn(async (_content: string) => {});
    const messages: Message[] = [
      { id: 'u', conversationId: 'c', role: 'user', content: 'Original prompt', reasoning: '', status: 'complete', createdAt: 1 },
      { id: 'a', conversationId: 'c', role: 'assistant', content: 'Partial answer', reasoning: '', status: 'error', createdAt: 2 },
    ];
    render(<Chat {...props} messages={messages} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Unsent draft' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry last prompt' })); });
    expect(onSend).toHaveBeenCalledWith('Original prompt');
    expect(screen.getByLabelText('Message')).toHaveValue('Unsent draft');
    expect(screen.getByText('Partial answer')).toBeInTheDocument();
  });
it('shows measured context usage in the context popover', () => {
     render(<Chat {...props} messages={[]} contextUsage={{ inputTokens: 123, responseReserve: 512, contextLength: 8192 }} />);
     const popover = screen.getByRole('dialog', { name: 'Context usage' });
     expect(popover).toHaveTextContent('123 input + 512 reserved / 8,192 tokens');
   });
    it('warns when the draft overflows the context window', async () => {
      apiMocks.contextPreflight.mockResolvedValue({ available: true, breakdown: { total: 9000, instructions: 50, tools: 30, history: 4000, draft: 4920, responseReserve: 512, contextLength: 8192, exact: true, fits: false, overflow: 'Over the context limit — compact history or shorten the draft.' } });
      render(<Chat {...props} messages={[]} ready={true} draft="test prompt" />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Over the context limit');
      });
    });
    it('triggers manual compaction from the context popover', async () => {
      apiMocks.compactConversation.mockResolvedValue({ note: 'Compacted 4 messages into artifact art-1', checkpoint: { cutoff: 12345 } });
      const messages: Message[] = [
        { id: '1', conversationId: 'c1', role: 'user', content: 'Turn 1', reasoning: '', status: 'complete', createdAt: 1 },
        { id: '2', conversationId: 'c1', role: 'assistant', content: 'Reply 1', reasoning: '', status: 'complete', createdAt: 2 },
        { id: '3', conversationId: 'c1', role: 'user', content: 'Turn 2', reasoning: '', status: 'complete', createdAt: 3 },
      ];
      render(<Chat {...props} conversationKey="c1" messages={messages} ready={true} draft="Next message" />);
      const compactBtn = await screen.findByRole('button', { name: 'Compact history' });
      fireEvent.click(compactBtn);
      await waitFor(() => expect(apiMocks.compactConversation).toHaveBeenCalledWith('c1'));
      expect(await screen.findByText('Compacted 4 messages into artifact art-1')).toBeInTheDocument();
    });
  it.each([
    ['complete', { isError: true, message: 'Process failed' }, 'allowed', 'Failed'],
    ['complete', { isError: true }, 'denied', 'Denied'],
    ['interrupted', 'Cancelled', 'allowed', 'Stopped · outcome unknown'],
    ['complete', { isError: false }, 'allowed', 'Finished'],
    ['complete', { status: 'partial', error: null, data: { excerpt: 'Saved output page' }, metadata: { truncated: true } }, 'allowed', 'Finished'],
    ['complete', { status: 'partial', error: { code: 'call-failed', message: 'Some work failed' } }, 'allowed', 'Failed'],
  ] as const)('reports %s tool outcomes accurately (%s)', (status, result, decision, label) => {
    const message: Message = { id: 'tool', conversationId: 'chat', role: 'tool', reasoning: '', createdAt: 0, status,
      content: JSON.stringify({ request: { connector: 'Local', name: 'run_code', decision }, result }) };
    render(<Chat {...props} messages={[message]} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
  it('blocks duplicate submission and preserves a new draft after rejection', async () => {
    let reject!: (error: Error) => void;
    const onSend = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    render(<Chat {...props} messages={[]} onSend={onSend} />);
    const input = screen.getByLabelText('Message');
    fireEvent.change(input, { target: { value: 'First request' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'Next draft' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('Rejected')));
    expect(input).toHaveValue('Next draft');
  });
});

it('renders an openui block from an assistant message and sends follow-up actions', async () => {
  const onSend = vi.fn(async (_content: string) => {});
  const messages: Message[] = [
    { id: 'u', conversationId: 'c', role: 'user', content: 'Show stats', reasoning: '', status: 'complete', createdAt: 1 },
    { id: 'a', conversationId: 'c', role: 'assistant', status: 'complete', reasoning: '', createdAt: 2,
      content: 'Here are your stats:\n\n```openui-lang\nroot = Response([s, b])\ns = Stat("Downloaded", "2.07 GB")\nb = Button("Show details")\n```\n' },
  ];
  render(<Chat {...props} messages={messages} onSend={onSend} />);
  expect(await screen.findByText('Downloaded')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Show details' }));
  expect(onSend).toHaveBeenCalledWith('Show details');
});

it('shows a saved generation error next to the partial response', () => {
  const message: Message = { id: 'failed', conversationId: 'chat', role: 'assistant', content: 'Partial result', reasoning: '', status: 'error', createdAt: 0, error: 'Response token limit reached. Increase the response limit.' };
  render(<Chat {...props} messages={[message]} />);
  expect(screen.getByText('Partial result')).toBeInTheDocument();
  expect(screen.getByText('Response token limit reached. Increase the response limit.')).toBeInTheDocument();
});

it('renders live activity timeline during generation', () => {
  const message: Message = { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 };
  render(
    <Chat
      {...props}
      messages={[message]}
      generating={true}
      liveActivity={{ state: 'ExecutingTools', activity: 'Querying system_time…' }}
    />
  );
  expect(screen.getByRole('status')).toHaveTextContent(/^Querying system_time$/);
  expect(screen.queryByText('Using tools')).toBeNull();
});

it('never shows a tool identifier, and keeps Stop and permissions in reach while a tool runs', () => {
  const message: Message = {
    id: 'command', conversationId: 'chat', role: 'tool', content: JSON.stringify({ request: { name: 'execute_command', arguments: { command: 'npm test' } } }),
    status: 'streaming', reasoning: '', createdAt: 1,
  };
  const onCancel = vi.fn();
  const view = render(<Chat {...props} messages={[]} generating liveActivity={{ state: 'ExecutingTools', activity: 'Running execute_command' }} onCancel={onCancel} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^Thinking$/);
  const activity = { state: 'executing_tools', activity: 'Checking remaining work…' };
  view.rerender(<Chat {...props} messages={[]} generating liveActivity={activity} onCancel={onCancel} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^Checking remaining work$/);
  for (const name of ['commandExecution', 'fileChange', 'Running tool…', 'Finished shell_run']) {
    view.rerender(<Chat {...props} messages={[]} generating liveActivity={{ state: 'executing_tools', activity: name }} onCancel={onCancel} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Thinking$/);
  }
  view.rerender(<Chat {...props} messages={[message]} generating liveActivity={activity} onCancel={onCancel} composerPermissions={<button>Permissions</button>}
    contextUsage={{ inputTokens: 512, responseReserve: 256, contextLength: 4096, outputTokens: 120 }} />);
  // The running row says what is happening, so the status line is silent.
  expect(screen.getAllByRole('status')).toEqual([screen.getByTestId('status-running')]);
  expect(screen.getByTestId('status-running')).toHaveTextContent(/^npm test$/);
  expect(screen.getByRole('button', { name: 'Stop response' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Permissions' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Transcript status')).toBeNull();
  fireEvent.keyDown(screen.getByRole('region', { name: 'Thread transcript' }), { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledOnce();
});

it('shows a floating jump-to-latest button with running dots only while generating', () => {
  const messages: Message[] = [
    { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 },
    { id: 'assistant-1', conversationId: 'chat', role: 'assistant', content: 'Answer', reasoning: '', status: 'complete', createdAt: 1 },
  ];
  const view = render(<Chat {...props} messages={messages} generating={false} />);
  const scroller = screen.getByRole('region', { name: 'Thread transcript' });
  const scrollTo = vi.fn();
  Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
  Object.defineProperty(scroller, 'scrollTop', { value: 800, writable: true, configurable: true });
  scroller.scrollTo = scrollTo;

  // Hidden when at the bottom, even while generating.
  expect(screen.queryByRole('button', { name: 'Jump to latest message' })).toBeNull();
  view.rerender(<Chat {...props} messages={messages} generating />);
  expect(screen.queryByRole('button', { name: 'Jump to latest message' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Interrupt response' })).toBeNull();

  // Idle and scrolled up: shows arrow-only floating button without animated dots.
  view.rerender(<Chat {...props} messages={messages} generating={false} />);
  scroller.scrollTop = 100;
  fireEvent.scroll(scroller);
  const idleButton = screen.getByRole('button', { name: 'Jump to latest message' });
  expect(idleButton).toHaveClass('transcript-jump');
  expect(idleButton).not.toHaveClass('is-running');
  expect(idleButton.querySelector('.transcript-jump-dots')).toBeNull();
  expect(idleButton.querySelector('.transcript-jump-arrow')).toBeInTheDocument();

  // Generating and scrolled up: shows three running dots and arrow for hover swap.
  view.rerender(<Chat {...props} messages={messages} generating />);
  const runningButton = screen.getByRole('button', { name: 'Jump to latest message' });
  expect(runningButton).toHaveClass('transcript-jump', 'is-running');
  expect(runningButton).toHaveAttribute('data-running', 'true');
  expect(runningButton.querySelectorAll('.transcript-jump-dots > span')).toHaveLength(3);
  expect(runningButton.querySelector('.transcript-jump-arrow')).toBeInTheDocument();

  // Clicking jumps to the bottom and hides the button.
  fireEvent.click(runningButton);
  expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
  expect(screen.queryByRole('button', { name: 'Jump to latest message' })).toBeNull();
});

it('shows no writing indicator once answer text is on screen, while keeping tool status', () => {
  const messages: Message[] = [
    { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 },
    { id: 'assistant-1', conversationId: 'chat', role: 'assistant', content: 'Here is the answer', reasoning: '', status: 'streaming', createdAt: 1 },
  ];
  const view = render(<Chat {...props} messages={messages} generating liveActivity={{ activity: 'Generating response…' }} />);
  const answer = screen.getByRole('article', { name: 'assistant message' });
  expect(within(answer).getByText('Here is the answer')).toBeInTheDocument();
  expect(within(answer).queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByText('Writing')).not.toBeInTheDocument();
  expect(screen.queryByText('Writing the answer')).not.toBeInTheDocument();
  expect(within(answer).queryByRole('button', { name: 'Copy message' })).not.toBeInTheDocument();
  view.rerender(<Chat {...props} messages={messages} generating activeHarness="antigravity" liveActivity={{ state: 'running', activity: 'Running antigravity…' }} />);
  expect(screen.getByRole('button', { name: 'Stop response' })).toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(view.container.querySelector('.activity-live')).toBeEmptyDOMElement();
  view.rerender(<Chat {...props} messages={[messages[0], { ...messages[1], content: '' }]} generating liveActivity={{ state: 'ExecutingTools', activity: 'Reading src/App.tsx' }} />);
  expect(screen.getByText('Reading src/App.tsx').closest('[role="status"]')).toBeInTheDocument();
  expect(screen.queryByText('Using tools')).toBeNull();
});

it('says the run is still going when the answer stops arriving', () => {
  vi.useFakeTimers();
  try {
    const messages: Message[] = [
      { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 },
      { id: 'assistant-1', conversationId: 'chat', role: 'assistant', content: 'Here is', reasoning: '', status: 'streaming', createdAt: 1 },
    ];
    const view = render(<Chat {...props} messages={messages} generating />);
    act(() => { vi.advanceTimersByTime(3000); });
    view.rerender(<Chat {...props} messages={[messages[0], { ...messages[1], content: 'Here is the answer' }]} generating />);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { vi.advanceTimersByTime(1500); });
    expect(screen.getByRole('status')).toHaveTextContent('Working');
  } finally { vi.useRealTimers(); }
});

it('says the model is thinking while it has not written yet', () => {
  const messages: Message[] = [
    { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 },
    { id: 'assistant-1', conversationId: 'chat', role: 'assistant', content: '', reasoning: '', status: 'streaming', createdAt: 1 },
  ];
  render(<Chat {...props} messages={messages} generating />);
  expect(screen.getByRole('status')).toHaveTextContent('Thinking');
});

it('inspects bounded tool output artifact on demand', async () => {
  apiMocks.getArtifact.mockResolvedValueOnce({
    id: 'art-xyz',
    conversationId: 'chat',
    runId: 'run-1',
    stepId: 'step-0',
    toolName: 'read_file',
    sha256: 'abc123',
    content: 'Complete unabridged file content from artifact store',
    createdAt: 0,
  });

  const toolMsg: Message = {
    id: 'tool-1',
    conversationId: 'chat',
    role: 'tool',
    reasoning: '',
    status: 'complete',
    createdAt: 0,
    content: JSON.stringify({
      request: { connector: 'Workspace', name: 'read_file', arguments: { path: 'data.txt' } },
      result: {
        _bounded: true,
        _artifactId: 'art-xyz',
        _originalBytes: 10240,
        content: 'Excerpt...',
      },
    }),
  };

  render(<Chat {...props} messages={[toolMsg]} />);
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  expect(screen.getByText(/Full result captured in artifact/)).toBeInTheDocument();
  expect(screen.getByText('art-xyz')).toBeInTheDocument();
  expect(screen.getByText('(10.0 KB)')).toBeInTheDocument();

  const inspectBtn = screen.getByRole('button', { name: 'Inspect artifact' });
  fireEvent.click(inspectBtn);

  await waitFor(() => expect(apiMocks.getArtifact).toHaveBeenCalledWith('art-xyz'));
  expect(await screen.findByText('Complete unabridged file content from artifact store')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Loaded' })).toBeInTheDocument();
});

it('opens model popover and triggers onSelectModel for local and remote models', async () => {
  const onSelectModel = vi.fn(async () => {});
  const providers: ProviderConnection[] = [
    {
      id: 'prov-openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiFormat: 'openai-chat-completions',
      hasApiKey: true,
      verified: true,
      lastTestedAt: 0,
      models: [
        { id: 'gpt-4o-mini', contextLength: 128000, maxOutputTokens: 4096, toolSupport: 'supported' },
      ],
    },
  ];

  render(
    <Chat
      {...props}
      messages={[]}
      providers={providers}
      onSelectModel={onSelectModel}
      modelLabel="Local · llama.cpp"
    />
  );

  const modelTrigger = screen.getByRole('button', { name: /Local · llama\.cpp/ });
  fireEvent.click(modelTrigger);

  expect(screen.getByRole('dialog', { name: 'Select model' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^OpenAI/ }));
  expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();

  // Select remote model
  fireEvent.click(screen.getByRole('button', { name: /gpt-4o-mini/ }));
  expect(onSelectModel).toHaveBeenCalledWith({ providerId: 'prov-openai', modelId: 'gpt-4o-mini' });

  // Disabled built-in local GGUF model option is not offered in the picker
  fireEvent.click(modelTrigger);
  expect(screen.queryByRole('button', { name: /^Local model\b/ })).not.toBeInTheDocument();
});

it('disables unconfigured or uncredentialed provider models in the picker', async () => {
  const onSelectModel = vi.fn(async () => {});
  const providers: ProviderConnection[] = [
    {
      id: 'prov-openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiFormat: 'openai-chat-completions',
      hasApiKey: true,
      verified: true,
      lastTestedAt: 0,
      models: [
        { id: 'configured', contextLength: 128000, maxOutputTokens: 4096, toolSupport: 'supported' },
        { id: 'unconfigured', contextLength: null, maxOutputTokens: null, toolSupport: 'unknown' },
      ],
    },
    {
      id: 'prov-nokey',
      name: 'NoKey',
      baseUrl: 'https://api.example.com',
      apiFormat: 'claude-messages',
      hasApiKey: false,
      verified: true,
      lastTestedAt: 0,
      models: [{ id: 'keyless', contextLength: 8192, maxOutputTokens: null, toolSupport: 'unknown' }],
    },
  ];

  render(<Chat {...props} messages={[]} providers={providers} onSelectModel={onSelectModel} modelLabel="Local · llama.cpp" />);
  fireEvent.click(screen.getByRole('button', { name: /Local · llama\.cpp/ }));

  fireEvent.click(screen.getByRole('button', { name: /^OpenAI/ }));
  const unconfigured = screen.getByRole('button', { name: /unconfigured/ });
  expect(unconfigured).toBeDisabled();
  expect(unconfigured.getAttribute('title')).toContain('context capacity');
  fireEvent.click(unconfigured);
  fireEvent.click(screen.getByRole('button', { name: /^NoKey/ }));
  const keyless = screen.getByRole('button', { name: /keyless/ });
  expect(keyless).toBeDisabled();
  expect(keyless.getAttribute('title')).toContain('API key');
  fireEvent.click(keyless);
  fireEvent.click(screen.getByRole('button', { name: /^OpenAI/ }));
  expect(onSelectModel).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: /^configured/ }));
  expect(onSelectModel).toHaveBeenCalledWith({ providerId: 'prov-openai', modelId: 'configured' });
});

it('displays scoped chat error and allows dismissing it', () => {
  const onDismissError = vi.fn();
  const message: Message = { id: 'user-1', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 };
  const { rerender } = render(
    <Chat
      {...props}
      messages={[message]}
      chatError="Inference failure: context blown"
      onDismissError={onDismissError}
    />
  );

  expect(screen.getByRole('alert')).toHaveTextContent('Inference failure: context blown');
  const dismissBtn = screen.getByRole('button', { name: 'Dismiss error' });
  fireEvent.click(dismissBtn);
  expect(onDismissError).toHaveBeenCalledTimes(1);

  // Without chatError, alert is not present
  rerender(<Chat {...props} messages={[message]} chatError="" onDismissError={onDismissError} />);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('renders reasoning block with thinking indicator while streaming and thought summary when complete', () => {
  const streamingMsg: Message = {
    id: 'asst-1',
    conversationId: 'chat',
    role: 'assistant',
    content: 'Final answer',
    reasoning: 'Analyzing query parameters...',
    status: 'streaming',
    createdAt: Date.now(),
  };

  const { rerender } = render(<Chat {...props} messages={[streamingMsg]} generating={true} />);

  expect(screen.queryByText('Analyzing query parameters...')).toBeNull();
  fireEvent.click(screen.getByText('Thought'));
  expect(screen.getByText('Analyzing query parameters...')).toBeInTheDocument();

  const completedMsg: Message = {
    ...streamingMsg,
    status: 'complete',
  };

  rerender(<Chat {...props} messages={[completedMsg]} generating={false} />);
  expect(screen.getByText('Thought')).toBeInTheDocument();
});

it('renders copy button on markdown code blocks', async () => {
  const writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText: writeTextMock } });

  const codeMsg: Message = {
    id: 'asst-2',
    conversationId: 'chat',
    role: 'assistant',
    content: "```typescript\nconst greeting = 'hello';\n```",
    reasoning: '',
    status: 'complete',
    createdAt: 0,
  };

  render(<Chat {...props} messages={[codeMsg]} />);

  const copyBtn = screen.getByRole('button', { name: 'Copy code block' });
  expect(copyBtn).toBeInTheDocument();
  fireEvent.click(copyBtn);

  expect(writeTextMock).toHaveBeenCalledWith("const greeting = 'hello';");
  expect(await screen.findByText('Copied!')).toBeInTheDocument();
});



it('opens an assistant code block in the canvas and closes it', async () => {
  const messages: Message[] = [
    { id: 'u', conversationId: 'c', role: 'user', content: 'Show code', reasoning: '', status: 'complete', createdAt: 1 },
    { id: 'a', conversationId: 'c', role: 'assistant', status: 'complete', reasoning: '', createdAt: 2,
      content: 'Here you go:\n\n```python\nprint(1)\n```' },
  ];
  render(<Chat {...props} messages={messages} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open in canvas' }));
  const panel = await screen.findByRole('complementary', { name: 'Canvas: python snippet' });
  expect(within(panel).getByText('print(1)')).toBeInTheDocument();
  fireEvent.click(within(panel).getByRole('button', { name: 'Close canvas' }));
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
});

it('closes the canvas when the conversation changes', async () => {
  const messages: Message[] = [
    { id: 'u', conversationId: 'c1', role: 'user', content: 'Show code', reasoning: '', status: 'complete', createdAt: 1 },
    { id: 'a', conversationId: 'c1', role: 'assistant', status: 'complete', reasoning: '', createdAt: 2, content: '```python\nprint(1)\n```' },
  ];
  const view = render(<Chat {...props} conversationKey="c1" messages={messages} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open in canvas' }));
  expect(await screen.findByRole('complementary', { name: /Canvas:/ })).toBeInTheDocument();
  view.rerender(<Chat {...props} conversationKey="c2" messages={[]} />);
  expect(screen.queryByRole('complementary', { name: /Canvas:/ })).not.toBeInTheDocument();
});

it('navigates completed answer sections using canonical rendered headings', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    const message: Message = { id: 'outline', conversationId: 'outline-chat', role: 'assistant', reasoning: '# Internal notes', status: 'complete', createdAt: 1, content: '## Findings\n\nThe result.\n\n## Evidence\n\nThe sources.\n\n### Limits\n\nA limitation.\n\n```md\n## Not a section\n```' };
    render(<Chat {...props} conversationKey="outline-chat" messages={[message]} />);
    fireEvent.click(await screen.findByText('In this answer'));
    const navigation = screen.getByRole('navigation', { name: 'Answer sections' });
    expect(within(navigation).getAllByRole('button')).toHaveLength(3);
    expect(within(navigation).queryByText('Internal notes')).not.toBeInTheDocument();
    expect(within(navigation).queryByText('Not a section')).not.toBeInTheDocument();
    fireEvent.click(within(navigation).getByRole('button', { name: 'Evidence' }));
    expect(screen.getByRole('heading', { name: 'Evidence' })).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }));
    expect(screen.getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it('folds successful work when the answer arrives and retains the inspected tabs on reopen', () => {
  const base: Message = { id: 'u', role: 'user', conversationId: 'chat', status: 'complete', content: 'Test it', reasoning: '', createdAt: 0 };
  const read: Message = { ...base, role: 'tool', id: 'read', content: JSON.stringify({
    request: { name: 'Read', arguments: { file_path: 'timer.ts' } }, result: { stdout: 'const remaining = 0' },
  }) };
  const run = (status: Message['status']): Message => ({ ...base, role: 'tool', id: 'run', status, content: JSON.stringify({
    request: { name: 'commandExecution', arguments: { command: 'npm test' } }, result: { stdout: 'testing' },
  }) });
  const view = render(<Chat {...props} messages={[base, read, run('streaming')]} generating liveActivity={{ state: 'running', activity: 'Running ChatGPT…' }} />);
  expect(screen.getByText('timer.ts')).toBeVisible();
  expect(screen.queryByText('Running ChatGPT…')).toBeNull();
  expect(view.container.querySelectorAll('.activity-sweep')).toHaveLength(1);
  expect(view.container.querySelector('.terminal-cursor')).toBeNull();
  const answer: Message = { ...base, role: 'assistant', id: 'answer', status: 'streaming', content: 'All tests passed.' };
  view.rerender(<Chat {...props} messages={[base, read, run('complete'), { ...run('complete'), id: 'second-command', content: JSON.stringify({ request: { name: 'shell_run', arguments: { command: 'npm run build' } }, result: { exitCode: 0 } }) }, answer]} generating />);
  // Finished commands keep their rows, so nothing moves when the answer starts.
  expect(screen.getByLabelText('Ran npm run build')).toBeVisible();
  expect(screen.getByText('All tests passed.')).toBeVisible();
  expect(view.container.querySelector('.terminal-cursor')).toBeNull();
  fireEvent.click(screen.getByLabelText('Ran npm test'));
  fireEvent.click(screen.getByRole('button', { name: 'Command' }));
  const command = screen.getByLabelText('bash source');
  view.rerender(<Chat {...props} messages={[base, read, run('complete'), { ...answer, status: 'complete' }]} />);
  const work = screen.getByRole('button', { name: 'Worked · 2 steps' });
  // Someone was reading a step, so finishing does not close it on them.
  expect(work).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(work);
  expect(document.getElementById(work.getAttribute('aria-controls')!)).toHaveAttribute('inert');
  fireEvent.click(work);
  expect(screen.getByLabelText('bash source')).toBe(command);
});

it('keeps inspected command output open as temporary IDs are replaced by saved audit IDs', () => {
  const base: Message = { id: 'user', role: 'user', conversationId: 'chat', status: 'complete', content: 'Verify it', reasoning: '', createdAt: 0 };
  const command = (id: string, callId: string, status: Message['status']): Message => ({ ...base, id, role: 'tool', status, content: JSON.stringify({
    request: { name: 'shell_run', arguments: { command: callId }, runId: 'run', stepId: 'step', callId },
    result: { stdout: status === 'streaming' ? 'Working' : 'Done' },
  }) });
  const view = render(<Chat {...props} messages={[base, command('temp1', 'build', 'complete'), command('temp2', 'test', 'streaming')]} generating />);
  fireEvent.click(screen.getByLabelText('Running test'));
  const viewport = screen.getByTestId('terminal-viewport');
  view.rerender(<Chat {...props} messages={[base, command('saved1', 'build', 'complete'), command('saved2', 'test', 'complete')]} />);
  expect(screen.getByLabelText('Ran test').closest('details')).toHaveAttribute('open');
  expect(screen.getByTestId('terminal-viewport')).toBe(viewport);
  expect(viewport).toHaveTextContent('Done');
  expect(viewport.querySelector('.shell-prompt')).toHaveTextContent('$test');
  expect(screen.getByLabelText('Ran test').querySelector('.trace-icon-command')).toBeInTheDocument();
});

it('keeps a file open when a running read hands off to file contents', () => {
  const request = { name: 'read_file', arguments: { path: 'info.txt' } };
  const reading: Message = { id: 'file', conversationId: 'chat', role: 'tool', status: 'streaming', content: JSON.stringify({ request }), reasoning: '', createdAt: 0 };
  const view = render(<Chat {...props} generating messages={[reading]} />);
  fireEvent.click(screen.getByLabelText('Reading info.txt'));
  view.rerender(<Chat {...props} messages={[{ ...reading, status: 'complete', content: JSON.stringify({ request, result: { content: 'Ready' } }) }]} />);
  expect(screen.getByLabelText('Read info.txt').closest('details')).toHaveAttribute('open');
  expect(screen.getByLabelText('Contents of info.txt')).toHaveTextContent('Ready');
});

it('collapses finished turn work behind a single inline toggle, shows copy and fork icons, and opens mentioned files', async () => {
  const onOpenFile = vi.fn();
  const onOpenReview = vi.fn();
  const onForkMessage = vi.fn();
  apiMocks.getSessionEvents.mockResolvedValue([
    { id: 'e1', conversationId: 'c1', runId: 'r1', seq: 1, eventType: 'turn_start', payload: {}, createdAt: 1000, ignorable: false },
    { id: 'e2', conversationId: 'c1', runId: 'r1', seq: 2, eventType: 'turn_end', payload: { status: 'completed' }, createdAt: 121000, ignorable: false },
  ]);
  const messages: Message[] = [
    { id: 'u1', conversationId: 'c1', role: 'user', status: 'complete', content: 'Clean up Chat.tsx', reasoning: '', createdAt: 1000 },
    {
      id: 't1', conversationId: 'c1', role: 'tool', status: 'complete', reasoning: '', createdAt: 2000,
      content: JSON.stringify({
        request: { connector: 'Workspace', name: 'edit_file', arguments: { path: 'src/components/Chat.tsx' } },
        result: { diff: '--- a/src/components/Chat.tsx\n+++ b/src/components/Chat.tsx\n@@ -1 +1 @@\n-old\n+new' },
      }),
    },
    {
      id: 'a1', conversationId: 'c1', role: 'assistant', status: 'complete', reasoning: '', createdAt: 121000,
      content: 'Updated `Chat.tsx` and [transcript.css](file:///repo/src/transcript.css#L107) and verified `Chat.test.tsx`.',
    },
  ];

  render(
    <Chat
      {...props}
      conversationKey="c1"
      projectPath="/repo"
      messages={messages}
      onOpenFile={onOpenFile}
      onOpenReview={onOpenReview}
      onForkMessage={onForkMessage}
    />,
  );

  // Unified inline "Worked for 2m >" disclosure above the answer, with no redundant bottom summary line.
  const workToggle = await screen.findByRole('button', { name: 'Worked for 2m · 1 step' });
  expect(workToggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('Recorded work summary')).toBeNull();
  fireEvent.click(workToggle);
  expect(workToggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByTitle('src/components/Chat.tsx')).toBeVisible();

  // Post-message Copy + Fork icon duo on the finished assistant answer.
  const answer = screen.getByRole('article', { name: 'assistant message' });
  expect(within(answer).getByRole('button', { name: 'Copy message' })).toBeVisible();
  const forkBtn = within(answer).getByRole('button', { name: 'Fork thread from here' });
  expect(forkBtn).toBeVisible();
  fireEvent.click(forkBtn);
  expect(onForkMessage).toHaveBeenCalledWith('a1');

  // Inline file links render with file-type logos and open on the right side.
  const chatFileBtn = within(answer).getByRole('button', { name: 'Chat.tsx' });
  expect(chatFileBtn.querySelector('[data-file-icon="react"]')).not.toBeNull();
  fireEvent.click(chatFileBtn);
  expect(onOpenFile).toHaveBeenCalledWith('src/components/Chat.tsx', undefined);

  const cssFileBtn = within(answer).getByRole('button', { name: 'transcript.css' });
  expect(cssFileBtn.querySelector('[data-file-icon="css"]')).not.toBeNull();
  fireEvent.click(cssFileBtn);
  expect(onOpenFile).toHaveBeenCalledWith('src/transcript.css', 107);

  // Compact bottom file-changes bar wires Review to the workspace panel.
  fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
  expect(onOpenReview).toHaveBeenCalledOnce();
});

it('omits the LM Code message byline when running and when idle', () => {
  const user: Message = { id: 'u1', role: 'user', conversationId: 'chat', status: 'complete', content: 'hi', reasoning: '', createdAt: 0 };
  const streaming: Message = { id: 'a1', role: 'assistant', conversationId: 'chat', status: 'streaming', content: 'Working on it', reasoning: '', createdAt: 1 };
  const view = render(<Chat {...props} generating messages={[user, streaming]} />);
  expect(view.container.querySelector('.message-byline')).toBeNull();
  expect(screen.queryByText('LM Code')).toBeNull();

  view.rerender(<Chat {...props} messages={[user, { ...streaming, status: 'error', error: 'Unauthorized.' }]} />);
  expect(view.container.querySelector('.message-byline')).toBeNull();
  expect(screen.queryByText('LM Code')).toBeNull();
});

it('shows provider logo, multi-account badge, compact model name, and thinking level in the composer model pill', () => {
  const harnesses = [
    {
      id: 'antigravity',
      driver: 'antigravity' as const,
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
      isDefault: true,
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
    {
      id: 'antigravity-2',
      driver: 'antigravity' as const,
      name: 'Antigravity 2',
      installed: true,
      resolvedPath: '/usr/bin/agy',
      version: '1.5.24',
      authDetected: true,
      connected: true,
      authLabel: 'Google AI Ultra',
      authHint: 'Google AI Ultra',
      protocol: 'ACP',
      safetyNote: '',
      enabled: true,
      isDefault: false,
      models: [],
      supportedModes: ['default'],
      error: null,
    },
  ];

  render(
    <Chat
      {...props}
      messages={[]}
      externalHarnesses={harnesses}
      activeHarness="antigravity"
      activeHarnessModel="gemini-4-hydrogen"
      activeHarnessEffort="high"
      modelLabel="Antigravity · Gemini 4 Hydrogen"
      onSelectHarnessSelection={vi.fn(async () => {})}
    />,
  );

  const trigger = screen.getByRole('button', { name: 'Antigravity · Gemini 4 Hydrogen' });
  expect(trigger.querySelector('.ph-driver-antigravity')).toBeInTheDocument();
  expect(trigger.querySelector('.ph-icon-badge')).toHaveTextContent('AN');
  expect(trigger).toHaveTextContent('4 Hydrogen');
  expect(trigger).toHaveTextContent('High');
});

it('shows one thinking indicator before and during reasoning, then clears it for writing and approval', () => {
  const user: Message = { id: 'question', conversationId: 'chat', role: 'user', content: 'Hello', reasoning: '', status: 'complete', createdAt: 0 };
  const answer: Message = { id: 'answer', conversationId: 'chat', role: 'assistant', content: '', reasoning: 'Checking the project.', status: 'streaming', createdAt: 1 };
  const view = render(<Chat {...props} messages={[user]} generating liveActivity={{ activity: 'Thinking…' }} />);
  const markers = () => view.container.querySelectorAll<HTMLElement>('.thinking-indicator');
  expect(screen.getByRole('status')).toHaveTextContent('Thinking');
  expect(markers()).toHaveLength(1);
  expect(markers()[0]).toHaveAttribute('aria-hidden', 'true');
  expect(markers()[0].querySelector('svg')).toBeInTheDocument();
  view.rerender(<Chat {...props} messages={[user, answer]} generating liveActivity={{ activity: 'Thinking…' }} />);
  expect(markers()).toHaveLength(1);
  expect(screen.getByLabelText('Thinking')).toContainElement(markers()[0]);
  view.rerender(<Chat {...props} messages={[user, { ...answer, content: 'Hello!' }]} generating liveActivity={{ activity: 'Streaming response…' }} />);
  expect(markers()).toHaveLength(0);
  view.rerender(<Chat {...props} messages={[user, answer]} generating liveActivity={{ state: 'awaiting_approval' }} />);
  expect(markers()).toHaveLength(0);
  view.rerender(<Chat {...props} messages={[user]} generating activeHarness="antigravity" liveActivity={{ activity: 'Running antigravity…' }} />);
  expect(markers()).toHaveLength(1);
  view.rerender(<Chat {...props} messages={[user]} />);
  expect(markers()).toHaveLength(0);
});

it('keeps image previews and grouped edits in order when a completed turn is reopened', async () => {
  const user: Message = { id: 'u1', conversationId: 'chat', role: 'user', status: 'complete', content: 'Update the layout', reasoning: '', createdAt: 0 };
  const tool = (id: string, name: string, path: string, result: object): Message => ({
    ...user, role: 'tool', id, content: JSON.stringify({ request: { name, arguments: { path } }, result }),
  });
  const image = (id: string) => tool(id, 'workspace_view_image', id + '.png', { _screenshotArtifactIds: ['art_' + id.repeat(32)] });
  const edit = (id: string) => tool(id, 'edit_file', 'src/' + id + '.ts', { diff: '@@ -1 +1 @@\n-a\n+b' });
  const assistant: Message = { ...user, id: 'answer', role: 'assistant', content: 'Updated the layout.', reasoning: '**Checking the design**\n\nLooking at the examples.' };
  apiMocks.getArtifact.mockClear().mockResolvedValue({ conversationId: 'chat', mimeType: 'image/png', content: 'data:image/png;base64,abc' });
  const view = render(<Chat {...props} messages={[user, image('a'), image('b'), edit('one'), edit('two'), assistant]} />);
  expect(screen.getByText('Updated the layout.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Worked · 4 steps' }));
  expect(screen.getByRole('region', { name: 'File changes' })).toHaveTextContent('Edited 2 files');
  expect(screen.getByText('Checking the design')).toBeVisible();
  expect(view.container.querySelector('.trace-icon-thought svg')).toBeInTheDocument();
  const images = screen.getByRole('button', { name: 'Viewed 2 images' });
  const edits = ['Edited src/one.ts', 'Edited src/two.ts'].map(name => screen.getByLabelText(name));
  expect(images.compareDocumentPosition(edits[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(edits[0].compareDocumentPosition(edits[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(apiMocks.getArtifact).not.toHaveBeenCalled();
  fireEvent.click(images);
  expect(await screen.findByAltText('a.png')).toHaveAttribute('src', 'data:image/png;base64,abc');
  expect(await screen.findByAltText('b.png')).toBeVisible();
  for (const edit of edits) expect(edit).toHaveTextContent('+1−1');
});

it('renders user images above the bubble with centered turn timestamp and hover meta controls', () => {
  const now = new Date();
  const ts1 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 16, 32, 0).getTime();
  const ts2 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 16, 34, 0).getTime();
  const ts3 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 6, 0).getTime();
  const imagePayload = (text: string, count: number) => JSON.stringify({
    kind: 'lmcode-attachments-v1',
    text,
    attachments: Array.from({ length: count }, (_, idx) => ({
      name: `shot-${idx + 1}.png`,
      content: '',
      imageUrl: `data:image/png;base64,iVBORw0KGgo=`,
    })),
  });
  const messages: Message[] = [
    { id: 'u1', conversationId: 'chat', role: 'user', status: 'complete', content: imagePayload('Single image prompt', 1), reasoning: '', createdAt: ts1 },
    { id: 'a1', conversationId: 'chat', role: 'assistant', status: 'complete', content: 'Done.', reasoning: '', createdAt: ts1 + 10_000 },
    { id: 'u2', conversationId: 'chat', role: 'user', status: 'complete', content: 'Quick follow-up', reasoning: '', createdAt: ts2 },
    { id: 'a2', conversationId: 'chat', role: 'assistant', status: 'complete', content: 'Noted.', reasoning: '', createdAt: ts2 + 5_000 },
    { id: 'u3', conversationId: 'chat', role: 'user', status: 'complete', content: imagePayload('Three images prompt', 3), reasoning: '', createdAt: ts3 },
  ];

  const { container } = render(<Chat {...props} ready messages={messages} />);

  // Turn timestamp separators appear for the first turn and after >= 5 minutes, not for rapid follow-ups.
  const separators = Array.from(container.querySelectorAll('.turn-timestamp')).map(el => el.textContent);
  expect(separators).toEqual(['Today 16:32', 'Today 20:06']);

  const firstUser = container.querySelector('[data-message-id="u1"]') as HTMLElement;
  const firstImages = firstUser.querySelector('.message-user-images') as HTMLElement;
  const firstBubble = firstUser.querySelector('.message-user-bubble') as HTMLElement;
  const firstMeta = firstUser.querySelector('.message-user-meta') as HTMLElement;

  expect(firstImages).toBeInTheDocument();
  expect(firstUser.querySelector('details.message-attachment')).toBeNull();
  expect(firstImages.compareDocumentPosition(firstBubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(firstBubble.compareDocumentPosition(firstMeta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(firstMeta).getByText('16:32')).toBeInTheDocument();
  expect(within(firstMeta).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  expect(within(firstMeta).getByRole('button', { name: 'Edit and resend' })).toBeInTheDocument();

  const thirdUser = container.querySelector('[data-message-id="u3"]') as HTMLElement;
  expect(thirdUser.querySelectorAll('.message-user-images img')).toHaveLength(3);
  expect(within(thirdUser.querySelector('.message-user-meta') as HTMLElement).getByText('20:06')).toBeInTheDocument();
  expect(within(thirdUser).getByAltText('shot-1.png')).toBeVisible();
  expect(within(thirdUser).getByAltText('shot-3.png')).toBeVisible();
});

it('keeps non-image attachments inside the user bubble and preserves images when editing', () => {
  const send = vi.fn();
  const payload = JSON.stringify({
    kind: 'lmcode-attachments-v1',
    text: 'Check these',
    attachments: [
      { name: 'screen.png', content: '', imageUrl: 'data:image/png;base64,abc' },
      { name: 'notes.txt', content: 'hello world' },
    ],
  });
  const { container } = render(
    <Chat
      {...props}
      ready
      onSend={send}
      messages={[{ id: 'u1', conversationId: 'chat', role: 'user', status: 'complete', content: payload, reasoning: '', createdAt: Date.now() }]}
    />,
  );
  const user = container.querySelector('[data-message-id="u1"]') as HTMLElement;
  const bubble = user.querySelector('.message-user-bubble') as HTMLElement;
  expect(user.querySelectorAll('.message-user-images img')).toHaveLength(1);
  expect(bubble.querySelector('details.message-attachment summary')).toHaveTextContent('notes.txt');

  fireEvent.click(within(user).getByRole('button', { name: 'Edit and resend' }));
  const input = within(user).getByRole('textbox', { name: 'Edit message' });
  fireEvent.change(input, { target: { value: 'Updated prompt' } });
  fireEvent.click(within(user).getByRole('button', { name: 'Send edited' }));
  expect(send).toHaveBeenCalledTimes(1);
  const sent = JSON.parse(send.mock.calls[0][0]);
  expect(sent.text).toBe('Updated prompt');
  expect(sent.attachments).toHaveLength(2);
});

it('does not pull a reader back down on the next token or a late resize', () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  try {
    const answer: Message = { id: 'answer', conversationId: 'c', role: 'assistant', content: 'First', reasoning: '', status: 'streaming', createdAt: 1 };
    const view = render(<Chat {...props} messages={[answer]} generating />);
    const area = screen.getByRole('region', { name: 'Thread transcript' });
    Object.defineProperties(area, {
      scrollTop: { value: 600, writable: true }, scrollHeight: { value: 1050 }, clientHeight: { value: 400 },
    });
    fireEvent.wheel(area, { deltaY: -50 });
    fireEvent.scroll(area);
    view.rerender(<Chat {...props} messages={[{ ...answer, content: 'First sentence.' }]} generating />);
    act(() => observers.forEach(callback => callback([], {} as ResizeObserver)));
    expect(area.scrollTop).toBe(600);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('prompt stash', () => {
  const entry = { id: 'saved', createdAt: 12, preview: 'Review these', quotes: 1, files: 1 };
  const prompt = {
    draft: entry.preview,
    attachments: [{ id: 'file', name: 'item.txt', content: 'data', size: 4 }],
    quotes: [{ id: 'quote', text: 'quoted code' }],
  };
  const input = () => screen.getByLabelText('Message');
  const shortcut = () => fireEvent.keyDown(input(), { key: 's', ctrlKey: true });

  it('does no eager reads, copies the only saved prompt and can stash the entire composer again', async () => {
    apiMocks.listStashedPrompts.mockResolvedValue([entry]);
    apiMocks.readStashedPrompt.mockResolvedValue(prompt);
    const send = vi.fn();
    render(<Chat {...props} messages={[]} onSend={send} />);
    expect(apiMocks.listStashedPrompts).not.toHaveBeenCalled();
    shortcut();
    await screen.findByDisplayValue(entry.preview);
    expect(screen.getByText('item.txt')).toBeInTheDocument();
    expect(screen.getByText(/quoted code/)).toBeInTheDocument();
    expect(apiMocks.deleteStashedPrompt).not.toHaveBeenCalled();
    shortcut();
    await screen.findByText('Prompt stashed on this device.');
    expect(input()).toHaveValue('');
    expect(screen.queryByText('item.txt')).toBeNull();
    expect(screen.queryByText(/quoted code/)).toBeNull();
    expect(apiMocks.stashPrompt).toHaveBeenCalledWith({
      draft: entry.preview,
      attachments: [{ ...prompt.attachments[0], id: expect.not.stringMatching(/^file$/) }],
      quotes: [{ ...prompt.quotes[0], id: expect.not.stringMatching(/^quote$/) }],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('never clears on failure, an overlapping shortcut or changes during a write', async () => {
    let finish!: () => void;
    apiMocks.stashPrompt.mockRejectedValueOnce(new Error('Disk full'))
      .mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    render(<Chat {...props} messages={[]} />);
    fireEvent.change(input(), { target: { value: 'Original' } });
    shortcut();
    await screen.findByText('Disk full');
    expect(input()).toHaveValue('Original');
    shortcut();
    shortcut();
    fireEvent.change(input(), { target: { value: 'Updated' } });
    await act(async () => finish());
    expect(input()).toHaveValue('Updated');
    expect(apiMocks.stashPrompt).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Saved the earlier draft/)).toBeInTheDocument();
  });

  it.each(['dismiss', 'navigate'])('ignores a delayed restore after %s', async action => {
    let finish!: (value: typeof prompt) => void;
    apiMocks.listStashedPrompts.mockResolvedValue([entry, { ...entry, id: 'b', preview: 'Another' }]);
    apiMocks.readStashedPrompt.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<Chat {...props} messages={[]} draftOwner="a" />);
    shortcut();
    fireEvent.click(await screen.findByLabelText('Restore Review these'));
    expect(apiMocks.readStashedPrompt).toHaveBeenCalledWith(entry.id);
    if (action === 'navigate') rerender(<Chat {...props} messages={[]} draftOwner="b" />);
    else fireEvent.keyDown(screen.getByRole('dialog', { name: 'Prompt stash' }), { key: 'Escape' });
    await act(async () => finish(prompt));
    expect(screen.queryByRole('dialog', { name: 'Prompt stash' })).toBeNull();
    expect(input()).toHaveValue('');
    expect(screen.queryByText('item.txt')).toBeNull();
  });

  it('confirms deletion and appends to existing text without consuming the restored copy', async () => {
    apiMocks.listStashedPrompts.mockResolvedValue([entry, { ...entry, id: 'b', preview: 'Another' }]);
    apiMocks.readStashedPrompt.mockResolvedValue(prompt);
    render(<Chat {...props} messages={[]} />);
    fireEvent.change(input(), { target: { value: 'Context' } });
    fireEvent.click(screen.getByLabelText('Add files and tools'));
    fireEvent.click(screen.getByText('Prompt stash'));
    fireEvent.click(await screen.findByLabelText('Delete Another'));
    expect(apiMocks.deleteStashedPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Delete'));
    await waitFor(() => expect(screen.queryByLabelText('Append Another')).toBeNull());
    expect(apiMocks.deleteStashedPrompt).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByLabelText('Append Review these'));
    await waitFor(() => expect(input()).toHaveValue('Context\n\nReview these'));
    expect(input()).toHaveFocus();
    expect(apiMocks.deleteStashedPrompt).toHaveBeenCalledTimes(1);
  });
});

it('lets the user edit a restored review comment and sends feedback separately from the source', async () => {
  const send = vi.fn();
  const quote = { id: 'review', text: 'file.ts:2 (after)\n+run()', comment: 'Old comment' };
  apiMocks.listStashedPrompts.mockResolvedValue([{ id: 'review-stash' }]);
  apiMocks.readStashedPrompt.mockResolvedValue({ draft: 'Please fix.', attachments: [], quotes: [quote] });
  render(<Chat {...props} messages={[]} onSend={send} />);
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 's', ctrlKey: true });
  fireEvent.click(await screen.findByLabelText('Edit comment on file.ts:2 (after)'));
  fireEvent.change(await screen.findByLabelText('Review comment'), { target: { value: 'Handle errors.' } });
  fireEvent.click(screen.getByText('Save comment'));
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith('> file.ts:2 (after)\n> +run()\n\nHandle errors.\n\nPlease fix.'));
});

it('reveals the exact edit inside a collapsed turn when jumping from review', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  try {
    const base: Message = { id: 'question', role: 'user', conversationId: 'chat', status: 'complete', content: 'Change it', reasoning: '', createdAt: 1 };
    const edit = (id: string): Message => ({ ...base, id, role: 'tool', content: JSON.stringify({
      request: { name: 'edit_file', arguments: { path: 'foo.ts' } },
      result: { diff: '-old\n+' + id },
    }) });
    const messages: Message[] = [base, edit('first-edit'), edit('second-edit'), { ...base, id: 'end', role: 'assistant', content: 'Done.' }];
    const shown = vi.fn();
    const view = render(<Chat {...props} conversationKey="chat" messages={messages} />);
    view.rerender(<Chat {...props} conversationKey="chat" messages={messages} searchHit="question" sourceToolId="second-edit" onSearchHitShown={shown} />);
    await waitFor(() => expect(shown).toHaveBeenCalledWith('question'));
    expect(view.container.querySelector('[data-message-id="second-edit"]')).toHaveClass('search-highlight');
    expect(view.container.querySelector('[data-message-id="question"]')).not.toHaveClass('search-highlight');
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

describe('editing a message with attachments', () => {
  const pdf = 'data:application/pdf;base64,JVBERi0x';
  const content = JSON.stringify({ kind: 'lmcode-attachments-v1', text: 'Read these', attachments: [
    { name: 'spec.pdf', content: '', mediaUrl: pdf }, { name: 'notes.txt', content: 'old notes' },
  ] });
  it('keeps every file, and lets one be removed', () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const { container } = render(<Chat {...props} onSend={send}
      messages={[{ id: 'u1', conversationId: 'chat', role: 'user', status: 'complete', content, reasoning: '', createdAt: 1 }]} />);
    const user = within(container.querySelector('[data-message-id="u1"]') as HTMLElement);
    fireEvent.click(user.getByRole('button', { name: 'Edit and resend' }));
    expect(user.getByRole('textbox', { name: 'Edit message' })).toHaveValue('Read these');
    fireEvent.click(user.getByRole('button', { name: 'Remove notes.txt' }));
    fireEvent.click(user.getByRole('button', { name: 'Send edited' }));
    expect(JSON.parse(send.mock.calls[0][0]).attachments).toEqual([{ name: 'spec.pdf', content: '', mediaUrl: pdf }]);
  });
});

describe('an old search result', () => {
  const failed: Message[] = [
    { id: 'u1', conversationId: 'chat', role: 'user', content: 'Old prompt', reasoning: '', status: 'complete', createdAt: 1 },
    { id: 'a1', conversationId: 'chat', role: 'assistant', content: 'Old reply', reasoning: '', status: 'error', createdAt: 2 },
  ];
  it('offers no latest-turn action until the newest messages are loaded', async () => {
    const open = vi.fn(async () => undefined);
    const view = render(<Chat {...props} conversationKey="chat" messages={failed} loadNewerMessages={async () => {}} openTranscript={open} />);
    await screen.findByText('Old reply');
    expect(view.container.querySelector('.conversation-turn')).toHaveAttribute('data-latest', 'false');
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest message' }));
    expect(open).toHaveBeenCalledWith();
    view.rerender(<Chat {...props} conversationKey="chat" messages={failed} openTranscript={open} />);
    expect(view.container.querySelector('.conversation-turn')).toHaveAttribute('data-latest', 'true');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});

describe('find in thread', () => {
  const row = (id: string, role: 'user' | 'assistant', content: string, createdAt: number): Message =>
    ({ id, conversationId: 'chat', role, content, reasoning: '', status: 'complete', createdAt });
  const loaded = [row('u5', 'user', 'Deploy the app', 5), row('a5', 'assistant', 'Will deploy, then deploy again', 6)];
  const type = async (text: string) => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in thread' }), { target: { value: text } });
    await waitFor(() => expect(screen.getByRole('search')).toHaveTextContent(/ of |No matches/));
  };

  it('counts matches in the whole thread, walks through them, and loads the page of an older one', async () => {
    apiMocks.findInConversation.mockResolvedValue([{ messageId: 'u1', count: 1 }, { messageId: 'u5', count: 1 }, { messageId: 'a5', count: 2 }]);
    const open = vi.fn(async () => undefined);
    const cancel = vi.fn();
    render(<Chat {...props} onCancel={cancel} conversationKey="chat" messages={loaded} openTranscript={open} />);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    await type('deploy');
    const bar = screen.getByRole('search');
    const input = screen.getByRole('textbox', { name: 'Find in thread' });
    expect(apiMocks.findInConversation).toHaveBeenLastCalledWith('chat', 'deploy');
    // Starts at the first match on screen, not at the top of the thread.
    expect(bar).toHaveTextContent('2 of 4');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(bar).toHaveTextContent('3 of 4');
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }));
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(bar).toHaveTextContent('1 of 4');
    await waitFor(() => expect(open).toHaveBeenCalledWith('u1'));
    expect(open).toHaveBeenCalledOnce();
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(bar).toHaveTextContent('4 of 4');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('goes to the only match again when asked, and retries a page that did not load', async () => {
    apiMocks.findInConversation.mockResolvedValue([{ messageId: 'u1', count: 1 }]);
    const open = vi.fn(async () => undefined);
    render(<Chat {...props} conversationKey="chat" messages={loaded} openTranscript={open} />);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    await type('old');
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Find in thread' }), { key: 'Enter' });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  });

  it('says when nothing matches, and waits for a reply before moving pages', async () => {
    apiMocks.findInConversation.mockResolvedValue([]);
    const open = vi.fn(async () => undefined);
    const view = render(<Chat {...props} conversationKey="chat" messages={loaded} openTranscript={open} findRequest={0} />);
    view.rerender(<Chat {...props} conversationKey="chat" messages={loaded} openTranscript={open} findRequest={1} />);
    await type('missing');
    expect(screen.getByRole('search')).toHaveTextContent('No matches');
    expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled();
    apiMocks.findInConversation.mockResolvedValue([{ messageId: 'u1', count: 1 }]);
    view.rerender(<Chat {...props} generating conversationKey="chat" messages={loaded} openTranscript={open} findRequest={1} />);
    await waitFor(() => expect(screen.getByRole('search')).toHaveTextContent('Opens when the response finishes'));
    expect(open).not.toHaveBeenCalled();
  });
});

it('says once that a turn was stopped, and still marks an answer that breaks off', async () => {
  const user: Message = { id: 'u', conversationId: 'chat', role: 'user', status: 'complete', content: 'Run it', reasoning: '', createdAt: 0 };
  const step: Message = { ...user, id: 't', role: 'tool', createdAt: 2, content: JSON.stringify({ request: { name: 'shell_run', arguments: { command: 'npm test' } }, result: { data: { process: { id: 'p', state: 'stopped' } } } }) };
  const answer: Message = { ...user, id: 'a', role: 'assistant', content: '', status: 'interrupted', createdAt: 1 };
  const event = { conversationId: 'chat', runId: 'r', ignorable: false };
  apiMocks.getSessionEvents.mockResolvedValue([
    { ...event, id: 'e1', seq: 1, eventType: 'turn_start', payload: { messageId: 'u' }, createdAt: 0 },
    { ...event, id: 'e2', seq: 2, eventType: 'turn_end', payload: { status: 'cancelled' }, createdAt: 3000 },
  ]);
  const view = render(<Chat {...props} conversationKey="chat" messages={[user, step, answer]} />);
  expect(await screen.findByText('Stopped after 3s · 1 step')).toBeVisible();
  expect(screen.queryByText('Response stopped before it finished.')).toBeNull();
  view.rerender(<Chat {...props} conversationKey="chat" messages={[user, step, { ...answer, content: 'The tests are' }]} />);
  expect(screen.getByText('Response stopped before it finished.')).toBeVisible();
});

it('names a single image instead of counting it', () => {
  const user: Message = { id: 'u', conversationId: 'chat', role: 'user', status: 'complete', content: 'Look', reasoning: '', createdAt: 0 };
  const image: Message = { ...user, id: 'i', role: 'tool', createdAt: 1, content: JSON.stringify({ request: { name: 'workspace_view_image', arguments: { path: 'docs/a.png' } }, result: { _screenshotArtifactIds: ['art_' + 'a'.repeat(32)] } }) };
  render(<Chat {...props} messages={[user, image, { ...user, id: 'a', role: 'assistant', content: 'Fine.', createdAt: 2 }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Worked · 1 step' }));
  expect(screen.getByRole('button', { name: 'Viewed docs/a.png' })).toBeVisible();
});

it('holds the end of a long thread in place, and lets go of it on the home page', () => {
  const size = (name: 'scrollHeight' | 'clientHeight', value: number) => vi.spyOn(HTMLElement.prototype, name, 'get').mockReturnValue(value);
  const spies = [size('scrollHeight', 900), size('clientHeight', 400)];
  try {
    const user: Message = { id: 'u', conversationId: 'chat', role: 'user', status: 'complete', content: 'Hello', reasoning: '', createdAt: 0 };
    const view = render(<Chat {...props} messages={[user]} />);
    const floor = view.container.querySelector<HTMLElement>('.transcript-floor')!;
    expect(floor.style.height).toBe('900px');
    view.rerender(<Chat {...props} messages={[]} />);
    expect(floor.style.height).toBe('0px');
    // A thread that fits needs no floor, or a smaller window would scroll for nothing.
    spies[0].mockReturnValue(400);
    view.rerender(<Chat {...props} messages={[user]} />);
    expect(floor.style.height).toBe('0px');
  } finally { spies.forEach(spy => spy.mockRestore()); }
});

it('opens a thread at its last question when told to, and lets go once the reader moves', async () => {
  const { updateAppSettings } = await import('../lib/appSettings');
  const message = (id: string, role: 'user' | 'assistant', createdAt: number): Message => ({ id, conversationId: 'chat', role, status: 'complete', content: id, reasoning: '', createdAt });
  const messages = [message('u1', 'user', 0), message('a1', 'assistant', 1), message('u2', 'user', 2), message('a2', 'assistant', 3)];
  let scrolled = 0;
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(3000), vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500),
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => scrolled), vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(value => { scrolled = value; }),
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return { top: this.matches('[data-message-id="u2"]') ? 1220 - scrolled : 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => '' }; }),
  ];
  try {
    updateAppSettings({ openAt: 'question' });
    const view = render(<Chat {...props} conversationKey="one" messages={messages} />);
    expect(scrolled).toBe(1200);
    expect(screen.getByRole('button', { name: 'Jump to latest message' })).toBeVisible();
    // A thread that is working opens at its end.
    view.rerender(<Chat {...props} conversationKey="two" messages={messages} generating />);
    expect(scrolled).toBe(2500);
    updateAppSettings({ openAt: 'end' });
    view.rerender(<Chat {...props} conversationKey="three" messages={messages} />);
    expect(scrolled).toBe(2500);
  } finally { spies.forEach(spy => spy.mockRestore()); updateAppSettings({ openAt: 'end' }); }
});
