import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_REGISTRY } from '../settings/registry';
import { updateChatSettings } from '../lib/chatSettings';

const apiMocks = vi.hoisted(() => ({
  getPresentationDefault: vi.fn(),
  setPresentationDefault: vi.fn(),
  listSnapshots: vi.fn(),
  getStagedRevert: vi.fn(),
  stageRevert: vi.fn(),
  commitRevert: vi.fn(),
  discardRevert: vi.fn(),
  listPlugins: vi.fn(),
  savePlugin: vi.fn(),
  removePlugin: vi.fn(),
  listConnectors: vi.fn(),
  connectorTask: vi.fn(),
  disconnectConnector: vi.fn(),
  removeLocalConnector: vi.fn(),
  listSkills: vi.fn(),
  installSkill: vi.fn(),
  registerHtmlPreview: vi.fn(async () => ({ id: 'test', url: 'about:blank' })),
  releaseHtmlPreview: vi.fn(async () => {}),
  skillUpdateStatus: vi.fn(),
  getOfflineMode: vi.fn(),
  getWorkspace: vi.fn(),
  workspaceGit: vi.fn(),
  worktreeStatus: vi.fn(),
  listSubagents: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  api: apiMocks,
}));

import { ChatSettings } from './ChatSettings';
import { Connectors } from './Connectors';
import { PluginSettings } from './PluginSettings';
import { Skills } from './Skills';
import { ThreadDetails } from './ThreadDetails';
import { CanvasPanel } from './CanvasPanel';
import { MaintenanceSettings } from './MaintenanceSettings';
import { SnapshotsSettings } from './SnapshotsSettings';
import { KeybindingsSettings } from './KeybindingsSettings';

describe('audit remediation regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.connectorTask.mockResolvedValue([]);
    window.localStorage.clear();
    apiMocks.getPresentationDefault.mockResolvedValue('auto');
    apiMocks.setPresentationDefault.mockResolvedValue('visual');
    apiMocks.listSnapshots.mockResolvedValue([]);
    apiMocks.getStagedRevert.mockResolvedValue(null);
    apiMocks.getWorkspace.mockResolvedValue({ path: '/repo' });
    apiMocks.workspaceGit.mockResolvedValue({ isRepo: false, branch: '', files: [], ahead: 0, behind: 0, stashes: 0 });
    apiMocks.worktreeStatus.mockResolvedValue(null);
    apiMocks.listSubagents.mockResolvedValue([]);
  });

  it('checks cancellation by ID and clears a confirmed MCP task', async () => {
    const task = { server: 'local-qa', id: 'job-1', tool: 'echo' };
    apiMocks.listConnectors.mockResolvedValue([]);
    apiMocks.connectorTask.mockResolvedValueOnce([task])
      .mockResolvedValueOnce({ status: 'Cancellation requested' })
      .mockResolvedValueOnce({ status: 'Cancelled' });
    render(<Connectors />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel task' }));
    await waitFor(() => expect(screen.queryByText('Delegated tasks')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Cancelled');
    expect(apiMocks.connectorTask.mock.calls).toEqual([
      ['list'], ['cancel', task.server, task.id], ['check', task.server, task.id], ['list'],
    ]);
  });

  it('keeps a working MCP task and clears stale results on a failed check', async () => {
    const task = { server: 'local-qa', id: 'job-1', tool: 'echo' };
    apiMocks.listConnectors.mockResolvedValue([]);
    apiMocks.connectorTask.mockResolvedValueOnce([task])
      .mockResolvedValueOnce({ status: 'Cancellation requested' })
      .mockResolvedValueOnce({ status: 'Working' })
      .mockResolvedValueOnce([task])
      .mockRejectedValueOnce(new Error('No longer pending'));
    render(<Connectors />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel task' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cancellation requested');
    await userEvent.click(screen.getByRole('button', { name: 'Check result' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No longer pending');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Delegated tasks')).toBeNull();
  });

  it('removes dead settings pages and keeps Chat, Voice Agent, and Diagnostics registered', () => {
    const pages = SETTINGS_REGISTRY.map(entry => entry.page);
    for (const dead of ['models', 'computer-use', 'weather', 'language-servers', 'development-tools']) {
      expect(pages).not.toContain(dead);
    }
    expect(pages).toContain('voice-agent');
    expect(pages).toContain('inference');
    expect(pages).toContain('diagnostics');
  });

  it('mounts Response presentation defaults inside Settings -> Chat', async () => {
    render(
      <ChatSettings
        preferences={{
          runtimePath: '',
          modelPath: '',
          projectorPath: '',
          temperature: 0.7,
          topP: 0.95,
          maxTokens: 2048,
          systemPrompt: 'Helpful assistant.',
        }}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );
    expect(await screen.findByText('Response presentation')).toBeInTheDocument();
    const select = screen.getByRole('combobox', { name: 'Response presentation' });
    await userEvent.click(select);
    expect(screen.getByRole('option', { name: /^Visual/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /^Text only/ })).toBeInTheDocument();
  });

  it('exposes Apply revert and Discard when a snapshot revert is staged', async () => {
    apiMocks.listSnapshots.mockResolvedValue([
      {
        id: 'snap-1',
        conversationId: 'conv-1',
        step: 1,
        label: 'Before edit',
        createdAt: Math.floor(Date.now() / 1000),
        files: [{ path: 'src/app.ts', existed: true, sha256: 'abc', bytes: 42 }],
        skipped: [],
      },
    ]);
    apiMocks.getStagedRevert.mockResolvedValue({
      id: 'stage-1',
      snapshotId: 'snap-1',
      conversationId: 'conv-1',
      label: 'Before edit',
      paths: ['src/app.ts'],
      files: [{ path: 'src/app.ts', kind: 'modify', currentSha256: 'def', snapshotSha256: 'abc' }],
    });
    apiMocks.commitRevert.mockResolvedValue({
      snapshotId: 'snap-1',
      restored: ['src/app.ts'],
      deleted: [],
      failed: [],
    });

    render(<SnapshotsSettings conversationId="conv-1" />);
    const applyButton = await screen.findByRole('button', { name: 'Restore' });
    expect(screen.getByRole('button', { name: 'Keep the files' })).toBeInTheDocument();
    await userEvent.click(applyButton);
    await waitFor(() => expect(apiMocks.commitRevert).toHaveBeenCalledWith('stage-1'));
  });

  it('documents accurate keyboard shortcuts and clears lmcode-git-settings in maintenance', async () => {
    window.localStorage.setItem('lmcode-git-settings', JSON.stringify({ diffLayout: 'split' }));
    render(
      <>
        <KeybindingsSettings />
        <MaintenanceSettings
          onResetAppearance={vi.fn()}
          onNavigate={vi.fn()}
          onRefreshBootstrap={vi.fn(async () => {})}
        />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Change Ctrl+Shift+P for Open the command palette' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change Alt+Shift+V for Start or stop Live Voice' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset layout' }));
    expect(window.localStorage.getItem('lmcode-git-settings')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset it' }));
    expect(window.localStorage.getItem('lmcode-git-settings')).toBeNull();
  });

  it('describes Enter by the send and follow-up settings in use', async () => {
    render(<KeybindingsSettings />);
    const enter = () => screen.getByRole('img', { name: 'Enter' }).closest('.preference-row')!;
    const modified = () => screen.getByRole('img', { name: 'Ctrl+Enter' }).closest('.preference-row')!;
    expect(enter()).toHaveTextContent('Send, or steer a running response');
    expect(modified()).toHaveTextContent('Send, or queue a follow-up');
    act(() => { updateChatSettings({ sendShortcut: 'modEnter', followUpBehavior: 'queue' }); });
    expect(enter()).toHaveTextContent('New line, or queue a follow-up');
    expect(modified()).toHaveTextContent('Send, or steer a running response');
  });

  it('allows deleting broken plugins and preserves quoted command arguments with spaces', async () => {
    apiMocks.listPlugins.mockResolvedValue([
      {
        name: '',
        description: '',
        command: [],
        arguments: {},
        required: [],
        timeoutSeconds: 60,
        path: '/data/plugins/broken-tool.json',
        status: 'error',
        error: 'Invalid JSON',
      },
    ]);
    apiMocks.removePlugin.mockResolvedValue(undefined);
    apiMocks.savePlugin.mockImplementation(async (plugin: unknown) => plugin);

    render(<PluginSettings />);
    const removeBtn = await screen.findByRole('button', { name: 'Remove plugin broken-tool' });
    await userEvent.click(removeBtn);
    expect(apiMocks.removePlugin).toHaveBeenCalledWith('broken-tool');

    await userEvent.type(screen.getByLabelText('Name'), 'deploy');
    await userEvent.type(screen.getByLabelText('Command (argument list)'), 'bash "My Scripts/deploy now.sh" --env prod');
    await userEvent.click(screen.getByRole('button', { name: /Save command tool/ }));
    await waitFor(() =>
      expect(apiMocks.savePlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'deploy',
          command: ['bash', 'My Scripts/deploy now.sh', '--env', 'prod'],
        }),
      ),
    );
  });

  it('asks confirmation before removing a local MCP connector', async () => {
    apiMocks.listConnectors.mockResolvedValue([
      {
        id: 'local-1',
        description: 'My Local MCP',
        url: '',
        authType: 'local',
        connected: false,
        hasCredential: false,
        tools: [],
      },
    ]);
    apiMocks.disconnectConnector.mockResolvedValue(undefined);
    apiMocks.removeLocalConnector.mockResolvedValue(undefined);

    render(<Connectors />);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for My Local MCP' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove server' }));
    expect(apiMocks.removeLocalConnector).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
    await waitFor(() => expect(apiMocks.removeLocalConnector).toHaveBeenCalledWith('local-1'));
  });

  it('refreshes skill version status using the post-install state instead of stale pre-action state', async () => {
    const before = { id: 'demo-skill', description: 'Demo', repo: 'org/repo', revision: 'abc', sourcePath: 'demo', files: [], installed: false, active: false };
    const after = { ...before, installed: true };
    apiMocks.listSkills.mockResolvedValueOnce([before]).mockResolvedValueOnce([after]);
    apiMocks.installSkill.mockResolvedValue(undefined);
    apiMocks.skillUpdateStatus.mockResolvedValue({ catalogRevision: 'abc', installedRevision: 'abc', intact: true, updateAvailable: false });

    render(<Skills />);
    await userEvent.click(await screen.findByRole('button', { name: 'Install Demo skill' }));
    await waitFor(() => expect(apiMocks.skillUpdateStatus).toHaveBeenCalledWith('demo-skill'));
  });

  it('runs saved project scripts directly in the integrated terminal from ThreadDetails', async () => {
    window.localStorage.setItem(
      'lmcode.projectScripts.v1',
      JSON.stringify({ '/repo': [{ id: 's1', name: 'Test suite', command: 'npm test' }] }),
    );
    const onRunScript = vi.fn();
    const onClose = vi.fn();
    render(
      <ThreadDetails
        open
        onToggle={vi.fn()}
        onClose={onClose}
        workspacePath="/repo"
        conversationId="conv-1"
        revision="1"
        busy={false}
        onChooseWorkspace={vi.fn()}
        onOpenReview={vi.fn()}
        onOpenEditor={vi.fn()}
        onRunScript={onRunScript}
      />,
    );
    const runBtn = await screen.findByRole('button', { name: /^Test suite/ });
    await userEvent.click(runBtn);
    expect(onRunScript).toHaveBeenCalledWith('npm test');
    expect(onClose).toHaveBeenCalled();
  });

  it('does not close CanvasPanel on Escape when a modal dialog is open', () => {
    const onClose = vi.fn();
    render(
      <>
        <dialog open>Modal</dialog>
        <CanvasPanel
          artifact={{
            id: 'art-1',
            groupKey: 'g1',
            kind: 'html',
            language: 'html',
            title: 'Preview',
            code: '<p>Hello</p>',
            messageId: 'm1',
            version: 1,
          }}
          versionCount={1}
          onVersion={vi.fn()}
          onClose={onClose}
        />
      </>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
