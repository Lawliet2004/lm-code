import { choose, chosen } from '../test/choose';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from './Sidebar';
import type { WorkspaceIndex, Conversation } from '../lib/types';

const mocks = vi.hoisted(() => ({
  projectBranches: vi.fn(),
  projectRepositories: vi.fn(),
  removeProject: vi.fn(),
  saveProject: vi.fn(),
  saveTaskMeta: vi.fn(async () => undefined),
  moveThreads: vi.fn(async (ids: string[], _step: unknown): Promise<unknown> => ({ index: undefined, before: Object.fromEntries(ids.map(id => [id, {}])), busy: [] })),
  threadAgents: vi.fn(),
  confirm: vi.fn(),
  open: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: mocks.confirm,
  open: mocks.open,
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    projectBranches: mocks.projectBranches,
    projectRepositories: mocks.projectRepositories,
    removeProject: mocks.removeProject,
    saveProject: mocks.saveProject,
    saveTaskMeta: mocks.saveTaskMeta,
    moveThreads: mocks.moveThreads,
    threadAgents: mocks.threadAgents,
    searchSessions: async () => [],
  },
}));

const VIEW_KEY = 'lmcode-project-view-v2';
/** A saved view. The single thread list is the default, so folder tests ask for folders. */
function saveView(view: Record<string, unknown> = {}) {
  localStorage.setItem(VIEW_KEY, JSON.stringify({ 'Group By': 'Project', indicatorVersion: 2, layoutVersion: 1, ...view }));
}

beforeEach(() => { mocks.threadAgents.mockResolvedValue({ host: null, agents: {} }); });

describe('Sidebar project folders and actions', () => {
  const sampleWorkspace: WorkspaceIndex = {
    projects: [
      { id: 'alpha-proj', name: 'Alpha Project', path: 'C:/projects/alpha' },
      { id: 'beta-proj', name: 'Beta Project', path: 'C:/projects/beta' },
    ],
    tasks: {
      'chat-1': { projectId: 'alpha-proj', archived: false, pinned: false },
      'chat-2': { projectId: null, archived: false, pinned: false },
    },
  };

  const sampleConversations: Conversation[] = [
    { id: 'chat-1', title: 'Alpha task chat', updatedAt: 1000, providerId: null, modelId: null, providerSelectionRequired: false },
    { id: 'chat-2', title: 'General unfiled chat', updatedAt: 2000, providerId: null, modelId: null, providerSelectionRequired: false },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectBranches.mockResolvedValue({});
    localStorage.clear();
    // Fixtures use small timestamps; inactivity settling has its own tests.
    localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } }));
    saveView();
    mocks.confirm.mockResolvedValue(true);
    mocks.removeProject.mockImplementation(async (id: string) => ({
      projects: sampleWorkspace.projects.filter(p => p.id !== id),
      tasks: {
        ...sampleWorkspace.tasks,
        ...(id === 'alpha-proj' ? { 'chat-1': { projectId: null, archived: false, pinned: false } } : {}),
      },
    }));
  });

  it('organizes threads in persistent groups without moving their project', async () => {
    const user = userEvent.setup();
    const sidebar = <Sidebar page="chat" pendingConversationIds={['chat-1']} onPage={vi.fn()} conversations={sampleConversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />;
    const view = render(sidebar);
    await user.click(screen.getByLabelText('Options for Alpha task chat'));
    await user.click(screen.getByText('Thread group…'));
    await user.type(screen.getByLabelText('Thread group name'), 'Ship it{Enter}');
    expect(screen.getByText('Ship it')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Pin group Ship it'));
    await user.click(screen.getByText('Ship it'));
    expect(screen.getByLabelText('1 awaiting input')).toBeVisible();
    view.unmount();
    render(sidebar);
    expect(screen.getByLabelText('Unpin group Ship it')).toBeInTheDocument();
    expect(screen.getByText('Ship it').compareDocumentPosition(screen.getByText('Ungrouped')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Ship it')).toBeInTheDocument();
    expect(screen.getByText('Ungrouped')).toBeInTheDocument();
    expect(mocks.saveTaskMeta).not.toHaveBeenCalled();
  });

  it('shows compact single-line rows when grouped by project and detailed folder/branch rows when grouped by none', async () => {
    const user = userEvent.setup();
    mocks.projectBranches.mockResolvedValueOnce({ 'alpha-proj': 'feature/sidebar' });
    render(<Sidebar page="chat" onPage={vi.fn()} conversations={sampleConversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />);

    // Project grouping renders compact single-line rows without folder badge or branch.
    const compactRow = screen.getByRole('button', { name: 'Alpha task chat' });
    expect(compactRow.closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(compactRow.querySelector('.thread-project')).toBeNull();
    expect(compactRow.querySelector('.thread-branch')).toBeNull();
    expect(compactRow.parentElement?.querySelector('time')).toHaveAttribute('datetime', new Date(1000).toISOString());
    const unfiledCompact = screen.getByRole('button', { name: 'General unfiled chat' });
    expect(unfiledCompact.closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(unfiledCompact.querySelector('.thread-project')).toBeNull();
    expect(mocks.projectBranches).not.toHaveBeenCalled();

    // Switching Group By to None switches to detailed rows with folder name, branch, and live refresh.
    await user.click(screen.getByRole('button', { name: 'Project view options' }));
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'None' }));
    expect(document.querySelector('.sidebar-section-header')).toBeNull();
    const detailedRow = screen.getByRole('button', { name: 'Alpha task chat' });
    expect(detailedRow.closest('.codex-chat-item')).toHaveClass('is-detailed');
    expect(within(detailedRow).getByText('Alpha Project')).toBeVisible();
    expect(await within(detailedRow).findByText('feature/sidebar')).toBeVisible();
    expect(mocks.projectBranches).toHaveBeenCalledWith(['alpha-proj']);
    expect(detailedRow.parentElement?.querySelector('time')).toHaveAttribute('datetime', new Date(1000).toISOString());
    const unfiledDetailed = screen.getByRole('button', { name: 'General unfiled chat' });
    expect(unfiledDetailed.closest('.codex-chat-item')).toHaveClass('is-detailed');
    expect(within(unfiledDetailed).getByText('No project')).toBeVisible();
    expect(unfiledDetailed.querySelector('.thread-branch')).toBeNull();

    mocks.projectBranches.mockResolvedValueOnce({ 'alpha-proj': 'main' });
    window.dispatchEvent(new Event('lmcode:git-branch-changed'));
    // The usual branch needs no line of its own.
    await waitFor(() => expect(within(detailedRow).queryByText('feature/sidebar')).toBeNull());
    expect(detailedRow.querySelector('.thread-branch')).toBeNull();
  });

  it('shows the request instead of a truncated attachment payload', () => {
    const conversations = [{ ...sampleConversations[0], title: '{"kind":"lmcode-attachments-v1","text":"Review this image","attachments":[' }];
    render(<Sidebar page="chat" onPage={vi.fn()} conversations={conversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />);
    expect(screen.getByRole('button', { name: 'Review this image' })).toBeVisible();
  });

  it('renders only registered projects with no built-in folder', () => {
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId="chat-1"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    expect(screen.getByText('Alpha Project', { selector: '.codex-folder-name' })).toBeInTheDocument();
    expect(screen.getByText('Beta Project')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New thread in lmCode' })).not.toBeInTheDocument();
    expect(screen.queryByText('Documents')).not.toBeInTheDocument();
  });

  it('previews the folder outside the scrolling list and dismisses it on scroll', async () => {
    render(<Sidebar page="chat" onPage={vi.fn()} conversations={sampleConversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />);
    const folder = screen.getByRole('button', { name: 'Alpha Project' });
    await userEvent.hover(folder);
    const preview = await screen.findByRole('tooltip');
    expect(preview.parentElement).toBe(document.body);
    expect(preview).toHaveTextContent('C:/projects/alpha');
    expect(preview).toHaveTextContent('1 thread');
    fireEvent.scroll(folder.closest('.sidebar-scroll')!);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows a delayed conversation preview with title, project and agent', async () => {
    const conversations = sampleConversations.map((conversation, index) => index === 0
      ? { ...conversation, updatedAt: Date.now() - 17 * 60 * 60 * 1000, modelId: 'debug-model' }
      : conversation);
    render(<Sidebar page="chat" onPage={vi.fn()} conversations={conversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />);
    const row = screen.getByRole('button', { name: /^Alpha task chat/ });
    expect(row).not.toHaveAttribute('title');
    await userEvent.hover(row);
    const preview = await screen.findByRole('tooltip');
    expect(preview).toHaveClass('conversation-hover-preview');
    expect(preview.firstElementChild).toHaveTextContent('Alpha task chat');
    expect(preview).toHaveTextContent('Alpha Project');
    expect(preview).not.toHaveTextContent('debug-model');
    expect(preview).not.toHaveTextContent('main');
    expect(Array.from(preview.querySelectorAll('.conversation-hover-row'), row => row.lastElementChild?.textContent))
      .toEqual(['Alpha Project', 'LM Code']);
    expect(preview.parentElement).toBe(document.body);
    await userEvent.unhover(row);
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeInTheDocument());

    await userEvent.hover(row);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(document.querySelector('[role="tooltip"]')).not.toBeInTheDocument();
  });

  it('starts a new chat directly scoped to a particular project folder via + button', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const newChatAlphaBtn = screen.getByRole('button', { name: 'New thread in Alpha Project' });
    await userEvent.click(newChatAlphaBtn);

    expect(onNew).toHaveBeenCalledTimes(1);
    expect(onNew).toHaveBeenCalledWith('alpha-proj');
  });

  it('starts a new chat via project options dropdown menu', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const optionsBtn = screen.getByRole('button', { name: 'Options for Beta Project' });
    await userEvent.click(optionsBtn);

    const newChatMenuItem = await screen.findByRole('menuitem', { name: 'New thread in Beta Project' });
    await userEvent.click(newChatMenuItem);

    expect(onNew).toHaveBeenCalledWith('beta-proj');
  });

  it('deletes a folder from the project section after confirmation', async () => {
    const onWorkspace = vi.fn();
    const onProject = vi.fn();
    const onDeleteConversations = vi.fn();

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId="chat-1"
        projectId="alpha-proj"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
        onWorkspace={onWorkspace}
        onProject={onProject}
        onDeleteConversations={onDeleteConversations}
      />
    );

    const optionsBtn = screen.getByRole('button', { name: 'Options for Alpha Project' });
    await userEvent.click(optionsBtn);

    const deleteBtn = await screen.findByRole('menuitem', { name: 'Delete folder Alpha Project' });
    await userEvent.click(deleteBtn);

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Remove "Alpha Project" from the project section?'),
      expect.objectContaining({ title: 'Remove project folder?', kind: 'warning' })
    );

    await waitFor(() => expect(mocks.removeProject).toHaveBeenCalledWith('alpha-proj', ['chat-1']));
    expect(onWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      projects: [{ id: 'beta-proj', name: 'Beta Project', path: 'C:/projects/beta' }],
    }));
    expect(onDeleteConversations).toHaveBeenCalledWith(['chat-1'], true);
    expect(onProject).toHaveBeenCalledWith(null);
  });

  it('cancelling the delete confirmation does not remove the project folder', async () => {
    mocks.confirm.mockResolvedValue(false);
    const onWorkspace = vi.fn();

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
        onWorkspace={onWorkspace}
      />
    );

    const optionsBtn = screen.getByRole('button', { name: 'Options for Alpha Project' });
    await userEvent.click(optionsBtn);

    const deleteBtn = await screen.findByRole('menuitem', { name: 'Delete folder Alpha Project' });
    await userEvent.click(deleteBtn);

    expect(mocks.confirm).toHaveBeenCalled();
    expect(mocks.removeProject).not.toHaveBeenCalled();
    expect(onWorkspace).not.toHaveBeenCalled();
  });

  it('offers delete and options controls on every folder', () => {
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        projectId="alpha-proj"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    for (const name of ['Alpha Project', 'Beta Project']) {
      expect(screen.getByRole('button', { name: `Delete folder ${name}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Options for ${name}` })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Delete folder lmCode' })).not.toBeInTheDocument();
  });

  it('renders unassigned chats flat without a folder', () => {
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    // chat-2 has projectId: null — it appears flat, outside any folder
    expect(screen.getByText('General unfiled chat')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New thread in lmCode' })).not.toBeInTheDocument();
  });

  it('scopes the top New chat button to the active folder', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        projectId="beta-proj"
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(onNew).toHaveBeenCalledWith('beta-proj');
  });

  it('scopes the top New chat button to the first folder when none is active', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(onNew).toHaveBeenCalledWith('alpha-proj');
  });

  it('scopes the top New chat button to the last used folder when projectId is cleared', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        projectId={null}
        lastProjectId="beta-proj"
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={{ ...sampleWorkspace, lastProjectId: 'beta-proj' }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(onNew).toHaveBeenCalledWith('beta-proj');
  });

  it('opens the folder picker then starts a chat inside it when no folders exist', async () => {
    const onNew = vi.fn();
    mocks.open.mockResolvedValue('C:/projects/gamma');
    mocks.saveProject.mockImplementation(async (project: { id: string; name: string; path: string }) => ({
      projects: [project],
      tasks: {},
    }));
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={[]}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={{ projects: [], tasks: {} }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));

    expect(mocks.open).not.toHaveBeenCalled();
    expect(onNew).toHaveBeenCalledWith(null);

    await userEvent.click(screen.getByRole('button', { name: 'Add project' }));
    expect(mocks.open).toHaveBeenCalled();
    await waitFor(() => expect(mocks.saveProject).toHaveBeenCalled());
    const savedProject = mocks.saveProject.mock.calls[0][0] as { id: string; name: string; path: string };
    expect(savedProject).toMatchObject({ name: 'gamma', path: 'C:/projects/gamma' });
    // New projects get a unique generated id, never a basename-derived one (A02).
    expect(savedProject.id).not.toBe('gamma');
    expect(savedProject.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('assigns distinct ids to two folders that share the same basename (A02)', async () => {
    const onWorkspace = vi.fn();
    mocks.open
      .mockResolvedValueOnce('C:/one/api')
      .mockResolvedValueOnce('C:/two/api');
    mocks.saveProject.mockImplementation(async (project: { id: string; name: string; path: string }) => ({
      projects: [project],
      tasks: {},
    }));

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={[]}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={{ projects: [], tasks: {} }}
        onWorkspace={onWorkspace}
      />
    );

    const addBtn = screen.getByRole('button', { name: 'Add project' });
    await userEvent.click(addBtn);
    await waitFor(() => expect(mocks.saveProject).toHaveBeenCalledTimes(1));
    await userEvent.click(addBtn);
    await waitFor(() => expect(mocks.saveProject).toHaveBeenCalledTimes(2));

    const first = mocks.saveProject.mock.calls[0][0] as { id: string; name: string; path: string };
    const second = mocks.saveProject.mock.calls[1][0] as { id: string; name: string; path: string };
    expect(first).toMatchObject({ name: 'api', path: 'C:/one/api' });
    expect(second).toMatchObject({ name: 'api', path: 'C:/two/api' });
    expect(first.id).not.toBe(second.id);
    expect(first.id).not.toBe('api');
    expect(second.id).not.toBe('api');
  });

  it('does not start a chat or surface an id when the project save fails (A02)', async () => {
    const onNew = vi.fn();
    mocks.open.mockResolvedValue('C:/projects/gamma');
    mocks.saveProject.mockRejectedValue(new Error('project id already exists with a different path'));

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={[]}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={{ projects: [], tasks: {} }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(mocks.saveProject).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('project id already exists'));
    expect(onNew).not.toHaveBeenCalled();
  });

  it('re-adding an already registered folder path keeps the existing project untouched (A02)', async () => {
    const onWorkspace = vi.fn();
    mocks.open.mockResolvedValue('C:/projects/alpha');

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
        onWorkspace={onWorkspace}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalled());
    expect(mocks.saveProject).not.toHaveBeenCalled();
    expect(onWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stays usable when sidebar width storage throws (A05)', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => { throw new DOMException('Access denied', 'SecurityError'); });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); });
    try {
      render(
        <Sidebar
          page="chat"
          onPage={vi.fn()}
          conversations={sampleConversations}
          activeId={null}
          onSelect={vi.fn()}
          onNew={vi.fn()}
          busy={false}
          search=""
          onSearch={vi.fn()}
          theme="dark"
          onTheme={vi.fn()}
          workspace={sampleWorkspace}
        />
      );
      expect(document.querySelector('aside.sidebar')).not.toBeNull();
      expect(screen.getByRole('button', { name: 'New thread' })).toBeEnabled();
      // Default settings apply, so these decades-old fixtures are settled.
      expect(screen.getByRole('button', { name: 'Settled' })).toHaveTextContent('Settled2');
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it('exposes the project disclosure as a button with expanded state (A14)', async () => {
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const disclosure = screen.getByRole('button', { name: 'Alpha Project' });
    // A real button — not a div — and it is not nested inside another button.
    expect(disclosure.tagName).toBe('BUTTON');
    expect(disclosure.closest('button')).toBe(disclosure);
    expect(disclosure.querySelector('button')).toBeNull();
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');

    await userEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Alpha task chat' })).not.toBeInTheDocument();

    await userEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Alpha task chat' })).toBeInTheDocument();
  });

  it('reaches project actions from the keyboard without hover (A14)', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const disclosure = screen.getByRole('button', { name: 'Beta Project' });
    disclosure.focus();

    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New thread in Beta Project' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete folder Beta Project' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options for Beta Project' }));

    // The keyboard can start a chat in the second project without any hover.
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'New thread in Beta Project' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'New thread in Beta Project' }));
    expect(onNew).toHaveBeenCalledWith('beta-proj');
  });

  it('allows deleting custom project folders directly via the trash icon button', async () => {
    const onWorkspace = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
        onWorkspace={onWorkspace}
      />
    );

    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const directTrashBtn = screen.getByRole('button', { name: 'Delete folder Alpha Project' });
    await userEvent.click(directTrashBtn);

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Remove "Alpha Project" from the project section?'),
      expect.objectContaining({ title: 'Remove project folder?', kind: 'warning' })
    );
    await waitFor(() => expect(mocks.removeProject).toHaveBeenCalledWith('alpha-proj'));
  });

  it('toggling folder collapse does not call onProject or change the active project', async () => {
    const onProject = vi.fn();

    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId="chat-1"
        projectId="alpha-proj"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
        onProject={onProject}
      />
    );

    const folderHeader = screen.getByText('Alpha Project', { selector: '.codex-folder-name' });
    await userEvent.click(folderHeader);

    // Previously, clicking a folder header called onProject(projectId) which caused bugs
    expect(onProject).not.toHaveBeenCalled();
  });

  it('renders the lmCode brand button and navigates home', async () => {
    const onPage = vi.fn();

    render(
      <Sidebar
        page="chat"
        onPage={onPage}
        conversations={sampleConversations}
        activeId={null}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        busy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const brandBtn = screen.getByRole('button', { name: 'LM Code home' });
    expect(brandBtn).not.toHaveTextContent('LM Code');
    expect(brandBtn.querySelector('img.chat-mark')).not.toBeNull();

    await userEvent.click(brandBtn);
    expect(onPage).toHaveBeenCalledWith('chat');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('allows creating new conversations in a folder and adding projects while another conversation is running', async () => {
    const onNew = vi.fn();
    render(
      <Sidebar
        page="chat"
        onPage={vi.fn()}
        conversations={sampleConversations}
        activeId="chat-1"
        projectId="alpha-proj"
        onSelect={vi.fn()}
        onNew={onNew}
        busy={true}
        navigationBusy={false}
        search=""
        onSearch={vi.fn()}
        theme="dark"
        onTheme={vi.fn()}
        workspace={sampleWorkspace}
      />
    );

    const newChatAlphaBtn = screen.getByRole('button', { name: 'New thread in Alpha Project' });
    expect(newChatAlphaBtn).toBeEnabled();
    await userEvent.click(newChatAlphaBtn);
    expect(onNew).toHaveBeenCalledWith('alpha-proj');

    const optionsBtn = screen.getByRole('button', { name: 'Options for Alpha Project' });
    expect(optionsBtn).toBeEnabled();
    await userEvent.click(optionsBtn);

    const menuNewChatBtn = await screen.findByRole('menuitem', { name: 'New thread in Alpha Project' });
    expect(menuNewChatBtn).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: 'Delete folder Alpha Project' })).toBeDisabled();
    await userEvent.click(menuNewChatBtn);
    expect(onNew).toHaveBeenCalledTimes(2);
    expect(onNew).toHaveBeenLastCalledWith('alpha-proj');

    expect(screen.getByRole('button', { name: 'Add project' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete folder Alpha Project' })).toBeDisabled();
  });
});


describe('Project view options', () => {
  const workspace = {
    projects: [{ id: 'p', name: 'Tools', path: '/tools' }, { id: 'q', name: 'App', path: '/app' }],
    tasks: {
      a: { projectId: 'p', archived: false, pinned: false },
      b: { projectId: 'p', archived: false, pinned: false },
      c: { projectId: 'q', archived: true, pinned: false },
    },
  };
  const props = {
    page: 'chat' as const, onPage: vi.fn(), activeId: null, onSelect: vi.fn(), onNew: vi.fn(),
    busy: false, search: '', onSearch: vi.fn(), theme: 'dark', onTheme: vi.fn(), workspace,
    conversations: ['Alpha', 'Beta', 'Gamma'].map((title, i) => ({
      title, id: 'abc'[i], updatedAt: i + 1, providerId: null, modelId: 'test', providerSelectionRequired: false,
    })),
    sessionRuns: { a: { unread: true, generating: true, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false, followUps: [], queuePaused: false } },
    onMarkAllRead: vi.fn(),
  };
  const trigger = () => screen.getByRole('button', { name: 'Project view options' });
  const chats = () => Array.from(document.querySelectorAll('.codex-chat-btn'), b => b.getAttribute('aria-label'));
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } }));
    saveView();
  });

  it('snoozes, exposes the wake action and never hides a request for input', async () => {
    const user = userEvent.setup();
    const onWorkspace = vi.fn();
    const sleeping = { ...workspace, tasks: { ...workspace.tasks, b: { ...workspace.tasks.b, snoozedAt: Date.now() } } };
    mocks.moveThreads.mockClear();
    mocks.moveThreads.mockResolvedValueOnce({ index: sleeping, before: {}, busy: [] }).mockResolvedValueOnce({ index: workspace, before: {}, busy: [] });
    const { rerender } = render(<Sidebar {...props} onWorkspace={onWorkspace} />);
    await user.click(screen.getByRole('button', { name: 'Options for Beta' }));
    await user.click(screen.getByRole('menuitem', { name: 'Snooze Beta' }));
    fireEvent.change(screen.getByLabelText('Custom time'), { target: { value: '2002-01-01T12:00' } });
    await user.click(screen.getByRole('button', { name: 'Snooze until then' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a future time');
    expect(mocks.moveThreads).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: 'Indefinitely' }));
    expect(mocks.moveThreads).toHaveBeenCalledWith(['b'], { kind: 'snooze', until: null });
    expect(onWorkspace).toHaveBeenCalledWith(sleeping);
    rerender(<Sidebar {...props} workspace={sleeping} />);
    expect(chats()).not.toContain('Beta');
    await user.click(screen.getByRole('button', { name: 'Snoozed' }));
    expect(screen.getByText('Snoozed indefinitely')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Options for Beta' }));
    await user.click(screen.getByRole('menuitem', { name: 'Wake Beta' }));
    expect(mocks.moveThreads).toHaveBeenLastCalledWith(['b'], { kind: 'wake' });
    rerender(<Sidebar {...props} workspace={sleeping} pendingConversationIds={['b']} />);
    expect(screen.queryByText('Snoozed')).toBeNull();
    expect(chats()).toContain('Beta');
    rerender(<Sidebar {...props} workspace={sleeping} sessionRuns={{ b: {
      ...props.sessionRuns.a, unread: false, approvals: [{ id: 'approval' } as import('../lib/types').ToolApproval],
    } }} />);
    expect(screen.queryByText('Snoozed')).toBeNull();
    expect(chats()).toContain('Beta');
  });

  it('returns deferred threads at the exact deadline without a provider call', () => {
    vi.useFakeTimers();
    try {
      const sleeping = { ...workspace, tasks: { ...workspace.tasks, b: {
        ...workspace.tasks.b, snoozedAt: Date.now(), snoozedUntil: Date.now() + 1234,
      } } };
      render(<Sidebar {...props} workspace={sleeping} />);
      expect(chats()).not.toContain('Beta');
      act(() => vi.advanceTimersByTime(1234));
      expect(chats()).toContain('Beta');
      expect(screen.queryByText('Snoozed')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('limits title result rows even when the selected conversation is last', async () => {
    const conversations = Array.from({ length: 200 }, (_, i) => ({
      ...props.conversations[0], id: 'item-' + i, title: 'Example ' + i, updatedAt: i,
    }));
    render(<Sidebar {...props} search="Example" activeId="item-0" conversations={conversations} />);
    expect(chats()).toHaveLength(31);
    expect(chats()).toContain('Example 0');
    await userEvent.click(screen.getByRole('button', { name: 'Show more (169)' }));
    expect(chats()).toHaveLength(61);
  });

  it('groups by live status without exposing folder actions, and restores the selection', async () => {
    const user = userEvent.setup();
    const first = render(<Sidebar {...props} />);
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Status' }));
    expect(screen.getByRole('button', { name: 'Working' })).toBeVisible();
    expect(screen.getByText('Status', { selector: '.sidebar-section-header span' })).toBeVisible();
    expect(screen.queryByLabelText('Delete folder Working')).toBeNull();
    expect(screen.getByRole('button', { name: 'Alpha' }).closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(screen.getByRole('button', { name: 'Alpha' }).querySelector('.thread-project')).toBeNull();
    await user.keyboard('{Escape}');
    expect(trigger()).toHaveFocus();
    first.unmount();
    render(<Sidebar {...props} />);
    expect(screen.getByRole('button', { name: 'Idle' })).toBeVisible();
  });

  it('temporarily pins running chats to the top and switches to the archive', async () => {
    const user = userEvent.setup();
    render(<Sidebar {...props} />);
    expect(chats()).toEqual(['Beta', 'Alpha']);
    await user.click(trigger());
    await user.click(screen.getByRole('switch', { name: 'Pin Running' }));
    const pinned = screen.getByRole('button', { name: 'Pinned' });
    expect(pinned).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: 'Running' })).toBeNull();
    expect(chats()).toEqual(['Alpha', 'Alpha', 'Beta']);
    await user.click(pinned);
    expect(pinned).toHaveAttribute('aria-expanded', 'false');
    expect(chats()).toEqual(['Alpha', 'Beta']);
    await user.click(trigger());
    await user.click(screen.getByRole('switch', { name: 'Archived Only' }));
    expect(chats()).toEqual(['Gamma']);
    await user.click(screen.getByRole('button', { name: 'Mark All as Read' }));
    expect(props.onMarkAllRead).toHaveBeenCalledOnce();
  });

  it('supports keyboard flyouts, filtering and collapsed advanced controls', async () => {
    const user = userEvent.setup();
    render(<Sidebar {...props} />);
    await user.click(trigger());
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('menuitemradio', { name: 'Project' })).toBeChecked();
    await user.keyboard('{ArrowLeft}');
    await user.click(screen.getByRole('button', { name: /Filters/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Unread' }));
    expect(chats()).toEqual(['Alpha']);
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.queryByRole('switch', { name: 'Pin Running' })).toBeNull();
  });

  it('combines projects in the same Git root and preserves original folder membership', async () => {
    mocks.projectRepositories.mockResolvedValue({ p: '/code/shared', q: '/code/shared' });
    const user = userEvent.setup();
    render(<Sidebar {...props} workspace={{ ...workspace, tasks: {
      ...workspace.tasks, b: { ...workspace.tasks.b, projectId: 'q' },
    } }} />);
    await user.click(trigger());
    await user.hover(screen.getByRole('button', { name: /Group By/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Repo' }));
    expect(await screen.findByRole('button', { name: 'shared' })).toBeVisible();
    expect(screen.getByText('Repositories', { selector: '.sidebar-section-header span' })).toBeVisible();
    expect(chats()).toEqual(['Beta', 'Alpha']);
    expect(screen.getByRole('button', { name: 'Alpha' }).closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(screen.getByRole('button', { name: 'Alpha' }).querySelector('.thread-project')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Project' }));
    expect(screen.getByRole('button', { name: 'Tools' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'App' })).toBeVisible();
    expect(chats()).toEqual(['Beta', 'Alpha']);
  });

  it('changes manual order and sorts chat titles', async () => {
    const user = userEvent.setup();
    render(<Sidebar {...props} />);
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Sort By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Manual Order' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Options for App' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(document.querySelector('.codex-folder-name')).toHaveTextContent('App');
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Sort By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Title' }));
    expect(chats()).toEqual(['Alpha', 'Beta']);
  });

  it('places newly created and recently used project folders at the top by default', async () => {
    const user = userEvent.setup();
    const folders = () => Array.from(
      document.querySelectorAll('.codex-project-group:not(.sidebar-archived-group):not(.sidebar-running-group) .codex-folder-name'),
      el => el.textContent,
    );
    mocks.open.mockResolvedValue('C:/gamma');
    mocks.saveProject.mockImplementation(async (project: { id: string; name: string; path: string }) => ({
      ...workspace,
      projects: [...workspace.projects, project],
    }));

    const { rerender } = render(<Sidebar {...props} />);
    // Tools has active chats (updatedAt 2); App has none -> Tools starts on top.
    expect(folders()).toEqual(['Tools', 'App']);

    // Adding a brand new folder puts it at the top, not at the bottom.
    await user.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(mocks.saveProject).toHaveBeenCalled());
    const createdProject = mocks.saveProject.mock.calls[0][0] as { id: string; name: string; path: string };
    rerender(<Sidebar {...props} workspace={{
      ...workspace,
      projects: [...workspace.projects, createdProject],
      projectUsedAt: { [createdProject.id]: Date.now() + 10_000 },
    }} />);
    expect(folders()).toEqual(['gamma', 'Tools', 'App']);

    // Starting a new chat in the bottom folder moves that folder to the top immediately.
    await user.click(screen.getByRole('button', { name: 'New thread in App' }));
    expect(folders()).toEqual(['App', 'gamma', 'Tools']);
  });

  it('previews Orbit and applies the indicator choice to pinned and project rows', async () => {
    const user = userEvent.setup();
    const multiProps = {
      ...props,
      workspace: {
        projects: [{ id: 'p', name: 'Tools', path: '/tools' }, { id: 'q', name: 'App', path: '/app' }],
        tasks: {
          a: { projectId: 'p', archived: false, pinned: false },
          b: { projectId: 'q', archived: false, pinned: false },
        },
        projectUsedAt: { p: 200, q: 100 },
      },
      conversations: [
        { id: 'a', title: 'Alpha', updatedAt: 200, providerId: null, modelId: 'test', providerSelectionRequired: false },
        { id: 'b', title: 'Beta', updatedAt: 100, providerId: null, modelId: 'test', providerSelectionRequired: false },
      ],
      sessionRuns: {
        b: { unread: false, generating: true, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false, followUps: [], queuePaused: false },
      },
    };
    const { rerender } = render(<Sidebar {...multiProps} />);
    const orbit = document.querySelector('.codex-chat-btn [data-running-indicator="orbit"]');
    expect(orbit).toHaveAttribute('fill', 'currentColor');
    expect(orbit?.querySelectorAll('circle')).toHaveLength(5);

    // Switch running indicator to Four Dots in Customize Sidebar.
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Running Indicator/ }));
    const preview = screen.getByRole('menuitemradio', { name: 'Orbit' });
    expect(preview).toBeChecked();
    expect(preview.querySelector('[data-running-indicator="orbit"]')).toBeVisible();
    const dots = screen.getByRole('menuitemradio', { name: 'Four Dots' });
    expect(dots.querySelector('[data-running-indicator="four-dots"]')).toBeVisible();
    await user.click(dots);
    expect(document.querySelector('[data-running-indicator="four-dots"]')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Pin Running' }));
    const pinned = screen.getByRole('region', { name: 'Pinned' });
    const topCopy = within(pinned).getByRole('button', { name: 'Beta' });
    expect(topCopy).toHaveAccessibleDescription(/^App, \d+mo, Working$/);
    expect(topCopy).toHaveTextContent('App');
    expect(chats()).toEqual(['Beta', 'Alpha', 'Beta']);
    expect(document.querySelectorAll('.codex-chat-btn [data-running-indicator="four-dots"]')).toHaveLength(2);
    await user.click(topCopy);
    expect(props.onSelect).toHaveBeenCalledWith('b');

    // Turning the indicator off keeps both copies and their timestamps.
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Running Indicator/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Off' }));
    expect(document.querySelector('[data-running-indicator]')).toBeNull();
    expect(pinned.querySelector('time')).toBeVisible();
    rerender(<Sidebar {...multiProps} sessionRuns={{}} />);
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull();
    // Selecting Beta moved App to the front of Recently Used.
    expect(chats()).toEqual(['Beta', 'Alpha']);
  });

  it('updates existing animated profiles once and preserves later choices and Off', async () => {
    const key = VIEW_KEY;
    localStorage.setItem(key, JSON.stringify({ 'Group By': 'Project', layoutVersion: 1, 'Running Indicator': 'Spinner', autoPin: true }));
    const first = render(<Sidebar {...props} />);
    expect(document.querySelectorAll('.codex-chat-btn [data-running-indicator="orbit"]')).toHaveLength(2);
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('button', { name: /Running Indicator/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Spinner' }));
    first.unmount();
    const second = render(<Sidebar {...props} />);
    expect(document.querySelectorAll('.codex-chat-btn [data-running-indicator="spinner"]')).toHaveLength(2);
    second.unmount();
    localStorage.setItem(key, JSON.stringify({ 'Running Indicator': 'Off' }));
    render(<Sidebar {...props} />);
    expect(document.querySelector('[data-running-indicator]')).toBeNull();
  });

  it('can use the chat thinking indicator for running sessions after reopening the sidebar', async () => {
    const first = render(<Sidebar {...props} />);
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole('button', { name: /Running Indicator/ }));
    const match = screen.getByRole('menuitemradio', { name: 'Match Chat' });
    expect(match.querySelectorAll('.thinking-indicator svg path')).toHaveLength(2);
    await userEvent.click(match);
    first.unmount();
    render(<Sidebar {...props} />);
    expect(document.querySelectorAll('.codex-chat-btn [data-running-indicator="chat"] .thinking-indicator')).toHaveLength(1);
  });

  it('reveals a collapsed project temporarily, including active tasks beyond the first six', async () => {
    localStorage.setItem('lmcode-collapsed-folders', JSON.stringify({ p: true }));
    saveView({ autoPin: true });
    const conversations = Array.from({ length: 8 }, (_, i) => ({
      ...props.conversations[0], id: String(i), title: `Task ${i}`, updatedAt: i + 1,
    }));
    const runs = Object.fromEntries(conversations.map(c => [c.id, props.sessionRuns.a]));
    const tasks = Object.fromEntries(conversations.map(c => [c.id, workspace.tasks.a]));
    const data = { ...props, conversations, workspace: { ...workspace, tasks } };
    const { rerender } = render(<Sidebar {...data} sessionRuns={runs} />);
    const folder = screen.getByRole('button', { name: 'Tools' });
    expect(folder).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('button', { name: 'Task 0' })).toHaveLength(2);
    expect(screen.queryByText('See all (8)')).toBeNull();
    await userEvent.click(folder);
    expect(screen.getAllByRole('button', { name: 'Task 0' })).toHaveLength(1);
    await userEvent.click(folder);
    rerender(<Sidebar {...data} sessionRuns={{}} />);
    expect(folder).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Pinned' })).toBeNull();
    rerender(<Sidebar {...data} sessionRuns={runs} />);
    expect(folder).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps manual pins after completion and edits only the copy that opened the menu', async () => {
    saveView({ autoPin: true });
    const data = { ...props, workspace: { ...workspace, tasks: {
      ...workspace.tasks, a: { ...workspace.tasks.a, pinned: true },
    } } };
    const { rerender } = render(<Sidebar {...data} />);
    const pinned = within(screen.getByRole('region', { name: 'Pinned' }));
    expect(pinned.getAllByRole('button', { name: 'Alpha' })).toHaveLength(1);
    rerender(<Sidebar {...data} sessionRuns={{}} />);
    expect(pinned.getByRole('button', { name: 'Alpha' })).toBeVisible();
    await userEvent.click(pinned.getByRole('button', { name: 'Options for Alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename Alpha' }));
    expect(pinned.getByRole('textbox', { name: 'Rename Alpha' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeVisible();
  });

  it('matches Unicode case and treats punctuation literally in conversation titles', () => {
    const conversations = [{ ...props.conversations[0], title: 'École [κόσμος]' }];
    const view = render(<Sidebar {...props} conversations={conversations} search="ÉCOLE [ΚΌΣΜΟΣ]" />);
    expect(chats()).toEqual(['École [κόσμος]']);
    view.rerender(<Sidebar {...props} conversations={conversations} search="École .*" />);
    expect(chats()).toEqual([]);
  });

  it('browses search results from the keyboard and opens the first match', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Sidebar {...props} conversations={props.conversations.slice(0, 2)} search="a" onSelect={onSelect} />);
    const input = screen.getByRole('searchbox');
    const rows = document.querySelectorAll('.codex-chat-btn');
    expect(rows).toHaveLength(2);
    await user.click(input);
    await user.keyboard('{ArrowDown}');
    expect(rows[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(input).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith(rows[0].getAttribute('aria-label') === 'Alpha' ? 'a' : 'b');
  });

  it('keeps approvals visible without spinning and shows search results only once', () => {
    saveView({ autoPin: true });
    const data = { ...props, sessionRuns: { a: { ...props.sessionRuns.a, generating: false,
      approvals: [{ id: '1', connector: 'Workspace', name: 'write', arguments: {} }],
    } } };
    const { rerender } = render(<Sidebar {...data} />);
    expect(screen.getAllByText('Input needed')).toHaveLength(2);
    expect(document.querySelector('[data-running-indicator]')).toBeNull();
    rerender(<Sidebar {...data} search="Alpha" />);
    expect(chats()).toEqual(['Alpha']);
    expect(screen.queryByRole('button', { name: 'Pinned' })).toBeNull();
  });

  it('opens the thread menu outside the clipped list and settles a thread', async () => {
    render(<Sidebar {...props} sessionRuns={{}} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Options for Alpha' })[0]);
    const menu = screen.getByRole('menu', { name: 'Options for Alpha' });
    expect(menu.closest('.codex-sidebar')).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Settle Alpha' }));
    expect(mocks.moveThreads).toHaveBeenLastCalledWith(['a'], { kind: 'settle' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps settled threads in their own group, and lets the user reopen them', async () => {
    const settledWorkspace = { ...workspace, tasks: {
      ...workspace.tasks, a: { ...workspace.tasks.a, pinned: false, settledAt: Date.now() },
    } };
    const { rerender } = render(<Sidebar {...props} workspace={settledWorkspace} sessionRuns={{}} />);
    expect(screen.queryByRole('button', { name: 'Alpha' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Settled' }));
    expect(await screen.findByRole('button', { name: 'Alpha' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Options for Alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reopen Alpha' }));
    expect(mocks.moveThreads).toHaveBeenLastCalledWith(['a'], { kind: 'reopen' });
    // Work in progress is never tucked away.
    rerender(<Sidebar {...props} workspace={settledWorkspace} />);
    expect(screen.queryByRole('button', { name: 'Settled' })).toBeNull();
  });

  it('lists many settled threads in steps', async () => {
    const now = Date.now();
    const many = Array.from({ length: 70 }, (_, i) => ({ ...props.conversations[0], id: `s${i}`, title: `Settled chat ${i}` }));
    const tasks = Object.fromEntries(many.map(item => [item.id, { projectId: null, archived: false, pinned: false, settledAt: now }]));
    render(<Sidebar {...props} conversations={many} workspace={{ ...workspace, tasks }} sessionRuns={{}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Settled' }));
    await screen.findByRole('button', { name: 'Show more (40)' });
    expect(screen.getAllByRole('button', { name: /^Settled chat \d+$/ })).toHaveLength(30);
    await userEvent.click(screen.getByRole('button', { name: 'Show more (40)' }));
    expect(screen.getAllByRole('button', { name: /^Settled chat \d+$/ })).toHaveLength(60);
  });

  it('hides sideChat conversations from the sidebar list', () => {
    render(<Sidebar {...props} workspace={{ ...workspace, tasks: {
      ...workspace.tasks, b: { ...workspace.tasks.b, sideChat: true },
    } }} />);
    expect(chats()).toEqual(['Alpha']);
  });

  it('adapts row layout, section headings, pinned rows, archived rows, subtitles, and search across every grouping', async () => {
    const user = userEvent.setup();
    mocks.projectBranches.mockResolvedValue({ p: 'feat/rows' });
    const data = {
      ...props,
      sessionRuns: {
        a: {
          ...props.sessionRuns.a,
          generating: false,
          approvals: [{ id: '1', connector: 'Workspace', name: 'write', arguments: {} }],
        },
      },
    };
    const { rerender } = render(<Sidebar {...data} />);

    // Environment grouping uses compact single-line rows and Environments heading.
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Environment' }));
    expect(screen.getByText('Environments', { selector: '.sidebar-section-header span' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Built-in' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Alpha' }).closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(screen.getByRole('button', { name: 'Alpha' }).querySelector('.thread-project')).toBeNull();

    // Subtitle: Model still renders on compact rows without adding folder or branch metadata.
    await user.click(screen.getByRole('button', { name: /Subtitle/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Model' }));
    expect(within(screen.getByRole('button', { name: 'Beta' })).getByText('test')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Beta' }).querySelector('.thread-project')).toBeNull();

    // Status grouping suppresses redundant status subtitle inside status groups, while keeping it in Pinned.
    await user.click(screen.getByRole('button', { name: /Subtitle/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Status' }));
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Status' }));
    await user.click(screen.getByRole('switch', { name: 'Pin Running' }));
    const pinned = within(screen.getByRole('region', { name: 'Pinned' }));
    expect(pinned.getByText('Input needed')).toBeVisible();
    expect(screen.getAllByText('Input needed', { selector: 'small' })).toHaveLength(1);
    expect(screen.queryAllByText('Idle', { selector: 'small' })).toHaveLength(0);

    // Search results are flat cross-project lists so they switch to detailed layout with folder & branch.
    rerender(<Sidebar {...data} search="Alpha" />);
    const searchRow = screen.getByRole('button', { name: 'Alpha' });
    expect(searchRow.closest('.codex-chat-item')).toHaveClass('is-detailed');
    expect(within(searchRow).getByText('Tools')).toBeVisible();
    expect(await within(searchRow).findByText('feat/rows')).toBeVisible();
    expect(within(searchRow).getByText('Input needed')).toBeVisible();

    // The Archived shelf is always compact; Archived Only follows the active grouping mode.
    rerender(<Sidebar {...data} search="" />);
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'None' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Archived' }));
    const archivedRow = screen.getByRole('button', { name: 'Gamma' });
    expect(archivedRow.closest('.sidebar-shelves')).not.toBeNull();
    expect(archivedRow.closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(within(archivedRow).getByText('AP')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Pinned' })).getByRole('button', { name: 'Alpha' }).closest('.codex-chat-item')).toHaveClass('is-detailed');

    await user.click(trigger());
    await user.click(screen.getByRole('switch', { name: 'Archived Only' }));
    expect(screen.getByRole('button', { name: 'Gamma' }).closest('.codex-chat-item')).toHaveClass('is-detailed');
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Project' }));
    expect(screen.getByRole('button', { name: 'Gamma' }).closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(screen.getByRole('button', { name: 'Gamma' }).querySelector('.thread-project')).toBeNull();
  });

  it('prevents text selection and toggles sidebar-resizing while dragging the resize handle', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      cb(0);
      return 1;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      const { unmount } = render(<Sidebar {...props} />);
      const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
      handle.setPointerCapture = vi.fn();
      handle.releasePointerCapture = vi.fn();
      handle.hasPointerCapture = vi.fn(() => true);

      // Right-click should not start a resize drag.
      fireEvent.pointerDown(handle, { pointerId: 1, button: 2, clientX: 260 });
      expect(document.documentElement.classList.contains('sidebar-resizing')).toBe(false);

      // Primary pointer drag prevents default selection and updates CSS width directly.
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 260 });
      Object.defineProperty(down, 'pointerId', { value: 7 });
      handle.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(document.documentElement.classList.contains('sidebar-resizing')).toBe(true);

      fireEvent.pointerMove(handle, { pointerId: 7, clientX: 340 });
      expect(document.documentElement.style.getPropertyValue('--sidebar-width')).toBe('340px');
      expect(handle).toHaveAttribute('aria-valuenow', '340');

      fireEvent.pointerUp(handle, { pointerId: 7, clientX: 340 });
      expect(document.documentElement.classList.contains('sidebar-resizing')).toBe(false);
      expect(localStorage.getItem('lmcode-sidebar-width')).toBe('340');

      // Double-click resets to default width.
      fireEvent.doubleClick(handle);
      expect(document.documentElement.style.getPropertyValue('--sidebar-width')).toBe('260px');

      // Unmounting mid-drag still clears the resizing class.
      fireEvent.pointerDown(handle, { pointerId: 9, button: 0, clientX: 260 });
      expect(document.documentElement.classList.contains('sidebar-resizing')).toBe(true);
      unmount();
      expect(document.documentElement.classList.contains('sidebar-resizing')).toBe(false);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});

describe('Single thread list', () => {
  const now = Date.now();
  const run = { unread: false, generating: false, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false, followUps: [], queuePaused: false };
  const workspace: WorkspaceIndex = {
    projects: [{ id: 'm', name: 'Matrix multiplication research', path: '/matrix' }, { id: 'p', name: 'py-rs', path: '/py-rs' }],
    tasks: {
      docs: { projectId: 'm', archived: false, pinned: false },
      repo: { projectId: 'p', archived: false, pinned: false },
      old: { projectId: 'm', archived: false, pinned: false, settledAt: now },
    },
  };
  const chat = (id: string, title: string, hours: number, providerId: string | null = null): Conversation =>
    ({ id, title, updatedAt: now - hours * 3_600_000, providerId, modelId: providerId && 'big-model', providerSelectionRequired: false });
  const instance = (id: string, displayName: string) => ({ id, driver: 'antigravity', displayName, enabled: true, model: '' });
  const providerHub = {
    config: { defaultInstanceId: 'lmcode', instances: [instance('ag', 'Antigravity'), instance('ag-2', 'Helium')], projectOverrides: {}, favorites: [] },
    drivers: [], statuses: [], checkedAt: 0,
  } as unknown as import('../lib/types').ProviderHubSnapshot;
  const props = {
    page: 'chat' as const, onPage: vi.fn(), activeId: null, onSelect: vi.fn(), onNew: vi.fn(), busy: false, search: '',
    onSearch: vi.fn(), theme: 'dark', onTheme: vi.fn(), workspace, providerHub,
    providers: [{ id: 'api', name: 'OpenRouter' }],
    conversations: [chat('docs', 'Session documentation', 1), chat('repo', 'Make repository public', 12, 'api'), chat('old', 'Finished work', 48)],
  };
  const row = (name: string) => screen.getByRole('button', { name }).closest<HTMLElement>('.codex-chat-item')!;
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.projectBranches.mockResolvedValue({ m: 'main', p: 'feat/v2-full-python' });
    mocks.threadAgents.mockResolvedValue({ host: 'papan-JARVIS', agents: { docs: 'ag-2', repo: 'lmcode' } });
  });

  it('is the default and labels each thread with its folder, age and agent', async () => {
    render(<Sidebar {...props} />);
    expect(document.querySelector('.codex-folder-header')).toBeNull();
    expect(document.querySelector('.sidebar-section-header')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add project folder' })).toBeNull();
    const docs = within(row('Session documentation'));
    expect(docs.getByText('MR')).toBeVisible();
    expect(docs.getByText('Matrix multiplication research')).toBeVisible();
    expect(docs.getByText('1h')).toBeVisible();
    expect(await docs.findByText('HE')).toBeVisible();
    const repo = within(row('Make repository public'));
    expect(repo.getByText('PR')).toBeVisible();
    expect(await repo.findByText('feat/v2-full-python')).toBeVisible();
    expect(row('Session documentation').querySelector('.thread-branch')).toBeNull();
  });

  it('names the folder, computer and agent on hover', async () => {
    render(<Sidebar {...props} />);
    await within(row('Session documentation')).findByText('HE');
    const lines = async (name: string) => {
      await userEvent.hover(screen.getByRole('button', { name }));
      const card = await screen.findByRole('tooltip');
      const text = Array.from(card.querySelectorAll('.conversation-hover-row'), item => item.lastElementChild?.textContent);
      await userEvent.unhover(screen.getByRole('button', { name }));
      return text;
    };
    expect(await lines('Session documentation')).toEqual(['Matrix multiplication research', 'papan-JARVIS', 'Helium · Antigravity']);
    expect(await lines('Make repository public')).toEqual(['py-rs', 'papan-JARVIS', 'OpenRouter · big-model']);
  });

  it('refreshes agents when a thread moves to another one', async () => {
    render(<Sidebar {...props} />);
    await within(row('Session documentation')).findByText('HE');
    mocks.threadAgents.mockResolvedValue({ host: null, agents: { docs: 'ag' } });
    act(() => { window.dispatchEvent(new Event('lmcode:thread-agent-changed')); });
    expect(await within(row('Session documentation')).findByText('AN')).toBeVisible();
  });

  it('shows live state in place of the age and withholds actions from busy threads', () => {
    render(<Sidebar {...props} sessionRuns={{
      docs: { ...run, unread: true },
      repo: { ...run, generating: true },
    }} />);
    expect(within(row('Session documentation')).getByText('Done')).toBeVisible();
    expect(row('Session documentation').querySelector('time')).toBeNull();
    expect(within(row('Make repository public')).getByText('Working')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Settle Make repository public' })).toBeNull();
    // An unread reply can be settled, but not put off unseen.
    expect(screen.getByRole('button', { name: 'Settle Session documentation' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Snooze Session documentation' })).toBeNull();
  });

  it('settles and snoozes straight from the row', async () => {
    render(<Sidebar {...props} />);
    await userEvent.click(screen.getByRole('button', { name: 'Settle Session documentation' }));
    expect(mocks.moveThreads).toHaveBeenLastCalledWith(['docs'], { kind: 'settle' });
    await userEvent.click(screen.getByRole('button', { name: 'Snooze Make repository public' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Indefinitely' }));
    expect(mocks.moveThreads).toHaveBeenLastCalledWith(['repo'], { kind: 'snooze', until: null });
  });

  it('keeps Settled at the bottom, outside the thread list, with one line per thread', async () => {
    render(<Sidebar {...props} footer={<nav aria-label="Dock" />} />);
    const settled = screen.getByRole('button', { name: 'Settled' });
    expect(settled).toHaveTextContent('Settled1');
    expect(settled.closest('.codex-project-list')).toBeNull();
    const shelves = settled.closest('.sidebar-shelves')!;
    expect(shelves.previousElementSibling).toHaveClass('codex-project-list');
    expect(shelves.nextElementSibling).toBe(screen.getByRole('navigation', { name: 'Dock' }));
    await userEvent.click(settled);
    await screen.findByRole('button', { name: 'Finished work' });
    expect(row('Finished work')).toHaveClass('is-compact');
    expect(within(row('Finished work')).getByText('MR')).toBeVisible();
  });

  it('treats settling a finished thread as having seen it', () => {
    const tasks = { ...workspace.tasks, docs: { ...workspace.tasks.docs, settledAt: now } };
    const { rerender } = render(<Sidebar {...props} workspace={{ ...workspace, tasks }} sessionRuns={{ docs: { ...run, unread: true } }} />);
    expect(screen.queryByRole('button', { name: 'Session documentation' })).toBeNull();
    // A later reply brings it back.
    rerender(<Sidebar {...props} workspace={{ ...workspace, tasks }} sessionRuns={{ docs: { ...run, unread: true } }}
      conversations={[{ ...props.conversations[0], updatedAt: now + 1 }]} />);
    expect(within(row('Session documentation')).getByText('Done')).toBeVisible();
  });

  it('lists a pinned thread once', () => {
    const tasks = { ...workspace.tasks, docs: { ...workspace.tasks.docs, pinned: true } };
    render(<Sidebar {...props} workspace={{ ...workspace, tasks }} />);
    expect(screen.getAllByRole('button', { name: 'Session documentation' })).toHaveLength(1);
    expect(within(screen.getByRole('region', { name: 'Pinned' })).getByRole('button', { name: 'Session documentation' })).toBeVisible();
  });

  it('shows more than six threads without a See all step', () => {
    const conversations = Array.from({ length: 9 }, (_, i) => chat(`t${i}`, `Thread ${i}`, i));
    render(<Sidebar {...props} conversations={conversations} />);
    expect(screen.getAllByRole('button', { name: /^Thread \d$/ })).toHaveLength(9);
    expect(screen.queryByText(/^See all/)).toBeNull();
  });

  it('opens a chat in a folder that was just added, since it has no row yet', async () => {
    mocks.open.mockResolvedValue('/work/gamma');
    mocks.saveProject.mockImplementation(async (project: WorkspaceIndex['projects'][number]) => ({ ...workspace, projects: [...workspace.projects, project] }));
    const onNew = vi.fn();
    render(<Sidebar {...props} onNew={onNew} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(onNew).toHaveBeenCalledWith(mocks.saveProject.mock.calls[0][0].id));
  });

  it('moves saved folder views to the thread list once and keeps a later choice', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ 'Group By': 'Project', indicatorVersion: 2 }));
    const first = render(<Sidebar {...props} />);
    expect(document.querySelector('.codex-folder-header')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Project view options' }));
    await userEvent.click(screen.getByRole('button', { name: /Group By/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Project' }));
    first.unmount();
    render(<Sidebar {...props} />);
    expect(document.querySelectorAll('.codex-folder-header')).toHaveLength(2);
  });
});

describe('saved searches and queues', () => {
  const task = { projectId: null, archived: false, pinned: false };
  const run = { unread: false, generating: false, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false, followUps: [], queuePaused: false };
  const queued = [{ content: 'next', steer: false }, { content: 'after', steer: false }];
  function View({ runs, openWindows }: { runs?: Record<string, typeof run>; openWindows?: Set<string> }) {
    const [search, setSearch] = useState('');
    return <Sidebar page="chat" onPage={vi.fn()} activeId={null} onSelect={vi.fn()} onNew={vi.fn()} busy={false} search={search} onSearch={setSearch}
      theme="dark" onTheme={vi.fn()} sessionRuns={runs} openWindows={openWindows}
      workspace={{ projects: [{ id: 'p', name: 'Tools', path: '/tools' }], tasks: { a: { ...task, projectId: 'p' }, b: task } }}
      conversations={['Alpha', 'Beta'].map((title, i) => ({ title, id: 'ab'[i], updatedAt: Date.now(), providerId: null, modelId: 'test', providerSelectionRequired: false }))} />;
  }
  const row = (name: string) => screen.queryByRole('button', { name });
  beforeEach(() => { localStorage.clear(); localStorage.setItem('lmcode.threadSettings.v1', JSON.stringify({ defaults: { autoSettleInactive: false } })); saveView({ 'Group By': 'None' }); });

  it('saves the current filters, applies them later without text, and removes them', async () => {
    const view = render(<View />);
    fireEvent.click(screen.getByRole('button', { name: /^Search/ }));
    choose('Search project', 'Tools');
    expect(row('Alpha')).toBeVisible();
    expect(row('Beta')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    fireEvent.change(screen.getByLabelText('Saved search name'), { target: { value: 'Tool work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
    expect(row('Beta')).toBeVisible();
    view.unmount();

    render(<View />);
    fireEvent.click(screen.getByRole('button', { name: /^Search/ }));
    expect(chosen('Search project')).toHaveTextContent('All projects');
    fireEvent.click(screen.getByRole('button', { name: 'Tool work' }));
    expect(screen.getByRole('button', { name: 'Tool work' })).toHaveAttribute('aria-pressed', 'true');
    expect(chosen('Search project')).toHaveTextContent('Tools');
    expect(row('Beta')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved search Tool work' }));
    expect(screen.queryByRole('button', { name: 'Tool work' })).toBeNull();
  });

  it('shows how many messages wait in each thread and whether they are paused', () => {
    const view = render(<View runs={{ a: { ...run, followUps: queued as never }, b: { ...run, followUps: queued.slice(1) as never, queuePaused: true } }} />);
    expect(row('Alpha')).toHaveAttribute('aria-description', expect.stringContaining('2 queued messages'));
    expect(row('Alpha')!.querySelector('.thread-queue')).toHaveTextContent('2');
    expect(row('Beta')).toHaveAttribute('aria-description', expect.stringContaining('1 queued message, paused'));
    expect(row('Beta')!.querySelector('.thread-queue')).toHaveAttribute('data-paused');
    view.rerender(<View openWindows={new Set(['b'])} runs={{ b: { ...run, followUps: queued as never, queuePaused: true } }} />);
    expect(row('Alpha')!.querySelector('.thread-queue')).toBeNull();
    expect(row('Beta')!.querySelector('.thread-queue')).not.toHaveAttribute('data-paused');
  });
});
