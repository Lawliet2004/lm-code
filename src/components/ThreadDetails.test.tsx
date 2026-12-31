import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadDetails, agentTree } from './ThreadDetails';
import { WorktreesSettings } from './WorktreesSettings';
import { GIT_BRANCH_CHANGED_EVENT } from '../lib/gitEvents';
import { resetDetectedEditorsCache } from '../lib/editors';

const workspaceGit = vi.fn();
const workspaceGitAction = vi.fn();
const openWorkspacePath = vi.fn();
const detectEditors = vi.fn();
const openInEditor = vi.fn();
const listSubagentRuns = vi.fn();

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    workspaceGit: (...args: unknown[]) => workspaceGit(...args),
    workspaceGitAction: (...args: unknown[]) => workspaceGitAction(...args),
    openWorkspacePath: (...args: unknown[]) => openWorkspacePath(...args),
    detectEditors: (...args: unknown[]) => detectEditors(...args),
    openInEditor: (...args: unknown[]) => openInEditor(...args),
    listSubagentRuns: (...args: unknown[]) => listSubagentRuns(...args),
  },
}));

function Harness({
  workspacePath = '/work/papan-JARVIS',
  projectName = 'papan-JARVIS',
  conversationId = null,
  onChooseWorkspace = vi.fn(),
  onOpenReview = vi.fn(),
  onOpenEditor = vi.fn(),
  onOpenThread,
}: {
  workspacePath?: string;
  projectName?: string;
  conversationId?: string | null;
  onChooseWorkspace?: () => void;
  onOpenReview?: () => void;
  onOpenEditor?: () => void;
  onOpenThread?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <ThreadDetails
      open={open}
      onToggle={() => setOpen(v => !v)}
      onClose={() => setOpen(false)}
      workspacePath={workspacePath}
      projectName={projectName}
      conversationId={conversationId}
      revision="rev-1"
      busy={false}
      onChooseWorkspace={onChooseWorkspace}
      onOpenReview={onOpenReview}
      onOpenEditor={onOpenEditor}
      onOpenThread={onOpenThread}
    />
  );
}

describe('ThreadDetails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetDetectedEditorsCache();
    detectEditors.mockResolvedValue([]);
    listSubagentRuns.mockResolvedValue([]);
    openInEditor.mockResolvedValue(undefined);
  });

  it('toggles thread details popover open and closed and renders git repository details', async () => {
    workspaceGit.mockResolvedValue({
      repository: true,
      branch: 'main',
      branches: ['main', 'feature/ui'],
      upstream: 'origin/main',
      status: ' M app.ts',
      diff: 'diff --git a/app.ts b/app.ts\n--- a/app.ts\n+++ b/app.ts\n@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n',
      files: [{ path: 'app.ts', status: ' M' }],
    });

    const user = userEvent.setup();
    render(<Harness />);

    const toggle = screen.getByRole('button', { name: 'Toggle thread details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Thread details' })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Thread details' })).toBeInTheDocument();
    expect(screen.getByText('papan-JARVIS')).toBeInTheDocument();
    expect(screen.getByText('Open in Files')).toBeInTheDocument();
    expect(screen.getByText('Add project script')).toBeInTheDocument();

    await waitFor(() => expect(screen.getByText('main')).toBeInTheDocument());
    expect(screen.getByText('Commit & push')).toBeInTheDocument();
    expect(screen.getByText('vs origin/main')).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Thread details' })).not.toBeInTheDocument();
  });

  it('shows Initialize Git when workspace is not a git repository and initializes on click', async () => {
    workspaceGit.mockResolvedValue({
      repository: false,
      branch: '',
      branches: [],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });
    workspaceGitAction.mockResolvedValue({
      repository: true,
      branch: 'main',
      branches: ['main'],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
    const initBtn = await screen.findByRole('button', { name: 'Initialize Git' });
    await user.click(initBtn);

    expect(workspaceGitAction).toHaveBeenCalledWith('/work/papan-JARVIS', { action: 'init' });
    await waitFor(() => expect(screen.getByText('main')).toBeInTheDocument());
  });

  it('supports adding and removing project scripts and opening files', async () => {
    workspaceGit.mockResolvedValue({
      repository: false,
      branch: '',
      branches: [],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });
    openWorkspacePath.mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
    await user.click(screen.getByRole('button', { name: 'Open in Files' }));
    expect(openWorkspacePath).toHaveBeenCalledWith('/work/papan-JARVIS', '/work/papan-JARVIS');

    await user.click(screen.getByRole('button', { name: 'Add project script' }));
    await user.type(screen.getByLabelText('Script name'), 'dev');
    await user.type(screen.getByLabelText('Script command'), 'npm run dev');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByText('dev')).toBeInTheDocument();
    expect(screen.getByText('npm run dev')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove script dev' }));
    expect(screen.queryByText('npm run dev')).not.toBeInTheDocument();
  });

  it('closes on Escape key', async () => {
    workspaceGit.mockResolvedValue({
      repository: false,
      branch: '',
      branches: [],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
    expect(screen.getByRole('region', { name: 'Thread details' })).toBeInTheDocument();

    const card = screen.getByRole('region', { name: 'Thread details' });
    await user.keyboard('{Escape}');
    expect(card).toHaveAttribute('inert');
    expect(screen.getByRole('button', { name: 'Toggle thread details' })).toHaveFocus();
    expect(screen.queryByRole('region', { name: 'Thread details' })).not.toBeInTheDocument();
  });

  it('detects installed editors with built-in logos, launches them, and remembers the selected editor', async () => {
    workspaceGit.mockResolvedValue({
      repository: false,
      branch: '',
      branches: [],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });
    detectEditors.mockResolvedValue([
      { id: 'vscode', name: 'VS Code', iconId: 'vscode' },
      { id: 'zed', name: 'Zed', iconId: 'zed' },
      { id: 'kiro', name: 'Kiro', iconId: 'kiro' },
      { id: 'intellij-idea', name: 'IntelliJ IDEA', iconId: 'intellij-idea' },
    ]);

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));

    const primaryBtn = await screen.findByRole('button', { name: 'Open in VS Code' });
    expect(primaryBtn.querySelector('.editor-brand-vscode')).toBeInTheDocument();

    await user.click(primaryBtn);
    expect(openInEditor).toHaveBeenCalledWith('vscode', '/work/papan-JARVIS', '/work/papan-JARVIS');

    await user.click(screen.getByRole('button', { name: 'More workspace open options' }));
    const menu = screen.getByRole('menu');
    expect(menu.querySelector('.editor-brand-vscode')).toBeInTheDocument();
    expect(menu.querySelector('.editor-brand-zed')).toBeInTheDocument();
    expect(menu.querySelector('.editor-brand-kiro')).toBeInTheDocument();
    expect(menu.querySelector('.editor-brand-intellij-idea')).toBeInTheDocument();
    expect(screen.getByText('Open in Files')).toBeInTheDocument();
    expect(screen.getByText('Built-in Editor')).toBeInTheDocument();
    expect(screen.queryByText('Open in Terminal')).not.toBeInTheDocument();
    expect(screen.getByText('Copy path')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: /^Zed/ }));
    expect(openInEditor).toHaveBeenCalledWith('zed', '/work/papan-JARVIS', '/work/papan-JARVIS');
    expect(await screen.findByRole('button', { name: 'Open in Zed' })).toBeInTheDocument();
  });

  it('falls back to the first available editor if a previously preferred editor is uninstalled', async () => {
    window.localStorage.setItem('lmcode.preferredEditor.v1', 'kiro');
    workspaceGit.mockResolvedValue({
      repository: false,
      branch: '',
      branches: [],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });
    detectEditors.mockResolvedValue([
      { id: 'intellij-idea', name: 'IntelliJ IDEA', iconId: 'intellij-idea' },
    ]);

    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
    const primaryBtn = await screen.findByRole('button', { name: 'Open in IntelliJ IDEA' });
    expect(primaryBtn.querySelector('.editor-brand-intellij-idea')).toBeInTheDocument();
  });

  it('allows switching branches before a conversation starts and notifies listeners', async () => {
    workspaceGit.mockResolvedValueOnce({
      repository: true,
      branch: 'main',
      branches: ['main', 'feature/ui'],
      upstream: 'origin/main',
      status: '',
      diff: '',
      files: [],
    }).mockResolvedValueOnce({
      repository: true,
      branch: 'feature/ui',
      branches: ['main', 'feature/ui'],
      upstream: null,
      status: '',
      diff: '',
      files: [],
    });

    const onBranchChanged = vi.fn();
    window.addEventListener(GIT_BRANCH_CHANGED_EVENT, onBranchChanged);
    try {
      const user = userEvent.setup();
      render(<Harness conversationId={null} />);

      await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
      const switchBtn = await screen.findByRole('button', { name: 'Switch branch' });
      await user.click(switchBtn);

      const menu = screen.getByRole('menu', { name: 'Git branches' });
      expect(menu).toBeInTheDocument();
      await user.click(screen.getByRole('menuitemradio', { name: 'feature/ui' }));

      await waitFor(() => expect(workspaceGit).toHaveBeenCalledWith('feature/ui', '/work/papan-JARVIS'));
      await waitFor(() => expect(screen.getByText('feature/ui')).toBeInTheDocument());
      expect(onBranchChanged).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(GIT_BRANCH_CHANGED_EVENT, onBranchChanged);
    }
  });

  it('shows branch read-only without switching controls once a conversation starts', async () => {
    workspaceGit.mockResolvedValue({
      repository: true,
      branch: 'main',
      branches: ['main', 'feature/ui'],
      upstream: 'origin/main',
      status: '',
      diff: '',
      files: [],
    });

    const user = userEvent.setup();
    const { rerender } = render(<Harness conversationId={null} />);

    await user.click(screen.getByRole('button', { name: 'Toggle thread details' }));
    await user.click(await screen.findByRole('button', { name: 'Switch branch' }));
    expect(screen.getByRole('menu', { name: 'Git branches' })).toBeInTheDocument();

    rerender(<Harness conversationId="conv-1" />);
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Git branches' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Switch branch' })).not.toBeInTheDocument();
    const branchText = screen.getByText('main');
    expect(branchText).toBeInTheDocument();
    expect(branchText.closest('button')).toBeNull();
  });
});

it('keeps every child in the agent tree when descendants arrive before their parents', () => {
  const children = Array.from({ length: 8 }, (_, i) => ({
    id: 'row' + i, conversationId: 'work', parentRunId: i ? 'child0' : 'main',
    childRunId: 'child' + i, depth: i ? 2 : 1, status: 'running', label: 'Job',
    prompt: 'Inspect', error: null, createdAt: 1, updatedAt: 2,
  }));
  const rows = agentTree(children.reverse());
  expect(rows).toHaveLength(8);
  expect(rows[0].sub.childRunId).toBe('child0');
  expect(rows.slice(1).every(row => row.level === 1)).toBe(true);
});

it('compares only explicitly selected repositories without switching the chat checkout', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  workspaceGit.mockClear().mockImplementation(async (_commit, root) => ({
    branch: root === '/api' ? 'backend' : 'frontend', files: [{ path: 'a.ts' }],
  }));
  render(<WorktreesSettings projects={[{ id: '1', name: 'API', path: '/api' }, { id: '2', name: 'Web', path: '/ui' }]} onOpen={open} />);
  await user.click(screen.getByText('Compare project changes'));
  expect(workspaceGit).not.toHaveBeenCalled();
  await user.click(screen.getByLabelText('API'));
  expect(await screen.findByText(/API · backend/)).toBeInTheDocument();
  expect(workspaceGit).toHaveBeenCalledExactlyOnceWith(undefined, '/api');
  await user.click(screen.getByLabelText('Web'));
  expect(await screen.findByText(/Web · frontend/)).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
});

it('opens the thread of a task on another agent, and messages only the others', async () => {
  const open = vi.fn();
  const task = { id: 'a', conversationId: 'conv-1', parentRunId: 'run', childRunId: 'c1', depth: 1, status: 'running',
    label: 'Check the docs', prompt: 'Look', error: null, createdAt: 1, updatedAt: 2, childConversationId: 'task-thread' };
  listSubagentRuns.mockResolvedValue([task, { ...task, id: 'b', childRunId: 'c2', label: 'Count files', childConversationId: null }]);
  workspaceGit.mockResolvedValue({ repository: false, branch: '', branches: [] });
  render(<Harness conversationId="conv-1" onOpenThread={open} />);
  await userEvent.click(screen.getByRole('button', { name: 'Toggle thread details' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Open the thread of Check the docs' }));
  expect(open).toHaveBeenCalledWith('task-thread');
  expect(screen.queryByRole('button', { name: 'Open the thread of Count files' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Message Check the docs', hidden: true })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Message Count files', hidden: true })).toBeInTheDocument();
});
