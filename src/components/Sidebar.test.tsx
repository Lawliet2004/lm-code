import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from './Sidebar';
import type { WorkspaceIndex, Conversation } from '../lib/types';

const mocks = vi.hoisted(() => ({
  projectBranches: vi.fn(),
  projectRepositories: vi.fn(),
  removeProject: vi.fn(),
  saveProject: vi.fn(),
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
    searchSessions: async () => [],
  },
}));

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
    mocks.confirm.mockResolvedValue(true);
    mocks.removeProject.mockImplementation(async (id: string) => ({
      projects: sampleWorkspace.projects.filter(p => p.id !== id),
      tasks: {
        ...sampleWorkspace.tasks,
        ...(id === 'alpha-proj' ? { 'chat-1': { projectId: null, archived: false, pinned: false } } : {}),
      },
    }));
  });

  it('shows compact single-line rows when grouped by project and detailed folder/branch rows when grouped by none', async () => {
    const user = userEvent.setup();
    mocks.projectBranches.mockResolvedValueOnce({ 'alpha-proj': 'feature/sidebar' });
    render(<Sidebar page="chat" onPage={vi.fn()} conversations={sampleConversations} activeId="chat-1"
      onSelect={vi.fn()} onNew={vi.fn()} busy={false} search="" onSearch={vi.fn()}
      theme="dark" onTheme={vi.fn()} workspace={sampleWorkspace} />);

    // Default Project grouping renders compact single-line rows without folder badge or branch.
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
    expect(screen.getByText('Conversations', { selector: '.sidebar-section-header span' })).toBeVisible();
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
    expect(await within(detailedRow).findByText('main')).toBeVisible();
    expect(within(detailedRow).queryByText('feature/sidebar')).toBeNull();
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
    expect(screen.queryByRole('button', { name: 'New chat in lmCode' })).not.toBeInTheDocument();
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
    expect(preview).toHaveTextContent('1 chat');
    fireEvent.scroll(folder.closest('.sidebar-scroll')!);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows a delayed conversation preview with title, relative time, and project only', async () => {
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
    expect(preview).toHaveTextContent('17 hours ago');
    expect(preview).toHaveTextContent('Alpha Project');
    expect(preview).not.toHaveTextContent('debug-model');
    expect(preview).not.toHaveTextContent('main');
    expect(preview).not.toHaveTextContent('Computer');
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

    const newChatAlphaBtn = screen.getByRole('button', { name: 'New chat in Alpha Project' });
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

    const newChatMenuItem = await screen.findByRole('menuitem', { name: 'New chat in Beta Project' });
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

    await waitFor(() => expect(mocks.removeProject).toHaveBeenCalledWith('alpha-proj'));
    expect(onWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      projects: [{ id: 'beta-proj', name: 'Beta Project', path: 'C:/projects/beta' }],
    }));
    expect(onDeleteConversations).toHaveBeenCalledWith(['chat-1']);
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
    expect(screen.queryByRole('button', { name: 'New chat in lmCode' })).not.toBeInTheDocument();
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

    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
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

    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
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

    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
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

    await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));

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
      expect(screen.getByRole('button', { name: 'New conversation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Alpha Project' })).toBeInTheDocument();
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
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New chat in Beta Project' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete folder Beta Project' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options for Beta Project' }));

    // The keyboard can start a chat in the second project without any hover.
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'New chat in Beta Project' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'New chat in Beta Project' }));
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

    const newChatAlphaBtn = screen.getByRole('button', { name: 'New chat in Alpha Project' });
    expect(newChatAlphaBtn).toBeEnabled();
    await userEvent.click(newChatAlphaBtn);
    expect(onNew).toHaveBeenCalledWith('alpha-proj');

    const optionsBtn = screen.getByRole('button', { name: 'Options for Alpha Project' });
    expect(optionsBtn).toBeEnabled();
    await userEvent.click(optionsBtn);

    const menuNewChatBtn = await screen.findByRole('menuitem', { name: 'New chat in Alpha Project' });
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
    sessionRuns: { a: { unread: true, generating: true, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false } },
    onMarkAllRead: vi.fn(),
  };
  const trigger = () => screen.getByRole('button', { name: 'Project view options' });
  const chats = () => Array.from(document.querySelectorAll('.codex-chat-btn'), b => b.getAttribute('aria-label'));
  beforeEach(() => { localStorage.clear(); });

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
    await user.click(screen.getByRole('button', { name: 'New chat in App' }));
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
        b: { unread: false, generating: true, approvals: [], messages: [], error: '', notice: '', activity: null, planMode: false },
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
    const key = 'lmcode-project-view-v2';
    localStorage.setItem(key, JSON.stringify({ 'Running Indicator': 'Spinner', autoPin: true }));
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
    localStorage.setItem('lmcode-project-view-v2', JSON.stringify({ autoPin: true }));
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
    localStorage.setItem('lmcode-project-view-v2', JSON.stringify({ autoPin: true }));
    const data = { ...props, workspace: { ...workspace, tasks: {
      ...workspace.tasks, a: { ...workspace.tasks.a, pinned: true },
    } } };
    const { rerender } = render(<Sidebar {...data} />);
    const pinned = within(screen.getByRole('region', { name: 'Pinned' }));
    expect(pinned.getAllByRole('button', { name: 'Alpha' })).toHaveLength(1);
    rerender(<Sidebar {...data} sessionRuns={{}} />);
    expect(pinned.getByRole('button', { name: 'Alpha' })).toBeVisible();
    await userEvent.click(pinned.getByRole('button', { name: 'Options for Alpha' }));
    await userEvent.click(pinned.getByRole('menuitem', { name: 'Rename Alpha' }));
    expect(pinned.getByRole('textbox', { name: 'Rename Alpha' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeVisible();
  });

  it('keeps approvals visible without spinning and shows search results only once', () => {
    localStorage.setItem('lmcode-project-view-v2', JSON.stringify({ autoPin: true }));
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

  it('hides sideChat conversations from the sidebar list', () => {
    render(<Sidebar {...props} workspace={{ ...workspace, tasks: {
      ...workspace.tasks, b: { ...workspace.tasks.b, sideChat: true },
    } }} />);
    expect(chats()).toEqual(['Alpha']);
  });

  it('adapts row layout, section headings, pinned rows, archived rows, subtitles, and search across every grouping', async () => {
    const user = userEvent.setup();
    mocks.projectBranches.mockResolvedValue({ p: 'main' });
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
    expect(await within(searchRow).findByText('main')).toBeVisible();
    expect(within(searchRow).getByText('Input needed')).toBeVisible();

    // Archived inline section and Archived Only follow the active grouping mode.
    rerender(<Sidebar {...data} search="" />);
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'None' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Archived' }));
    const archivedRow = screen.getByRole('button', { name: 'Gamma' });
    expect(archivedRow.closest('.codex-nested-tasks')).toHaveClass('is-detailed');
    expect(archivedRow.closest('.codex-chat-item')).toHaveClass('is-detailed');
    expect(within(archivedRow).getByText('App')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Pinned' })).getByRole('button', { name: 'Alpha' }).closest('.codex-chat-item')).toHaveClass('is-detailed');

    await user.click(trigger());
    await user.click(screen.getByRole('switch', { name: 'Archived Only' }));
    expect(screen.getByRole('button', { name: 'Gamma' }).closest('.codex-chat-item')).toHaveClass('is-detailed');
    await user.click(screen.getByRole('button', { name: /Group By/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Project' }));
    expect(screen.getByRole('button', { name: 'Gamma' }).closest('.codex-chat-item')).toHaveClass('is-compact');
    expect(screen.getByRole('button', { name: 'Gamma' }).querySelector('.thread-project')).toBeNull();
    expect(screen.getByRole('button', { name: 'Gamma' }).closest('.codex-nested-tasks')).not.toHaveClass('is-detailed');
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
