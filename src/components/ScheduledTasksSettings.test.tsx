import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduledTasksSettings } from './ScheduledTasksSettings';
import { SettingsNavigation } from './SettingsNavigation';
import { SETTINGS_REGISTRY } from '../settings/registry';
import { SCHEDULED_TASKS_STORAGE_KEY } from '../lib/scheduledTasks';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Project } from '../lib/types';

const apiMocks = vi.hoisted(() => ({
  workspaceGit: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  api: {
    workspaceGit: apiMocks.workspaceGit,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: apiMocks.confirm,
}));

const projects: Project[] = [
  { id: 'proj-dynavec', name: 'dynavec', path: '/workspace/dynavec' },
  { id: 'proj-api', name: 'api-server', path: '/workspace/api-server' },
];

const mockHub = {
  snapshot: {
    checkedAt: Date.now(),
    drivers: [],
    config: {
      defaultInstanceId: 'ag-1',
      projectOverrides: {},
      favorites: [],
      instances: [
        {
          id: 'ag-1',
          driver: 'antigravity',
          displayName: 'Antigravity',
          enabled: true,
          binaryPath: '',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: '4-hydrogen',
          reasoningEffort: 'default',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
      ],
    },
    statuses: [
      {
        instanceId: 'ag-1',
        driver: 'antigravity',
        displayName: 'Antigravity',
        enabled: true,
        isDefault: true,
        installed: true,
        resolvedPath: null,
        version: null,
        protocol: 'cli',
        safetyNote: '',
        supportedModes: [],
        checkedAt: Date.now(),
        error: null,
        auth: {
          status: 'authenticated',
          email: null,
          planLabel: null,
          method: null,
          hint: '',
        },
        models: [
          {
            id: '4-hydrogen',
            name: '4 Hydrogen',
            description: 'Fast reasoning model',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
          {
            id: '4-carbon',
            name: '4 Carbon',
            description: 'Deep reasoning model',
            isDefault: false,
            isCustom: false,
            hidden: false,
            supportedEfforts: [],
            defaultEffort: null,
          },
        ],
      },
    ],
  },
  setSnapshot: vi.fn(),
  refresh: vi.fn(),
  loading: false,
  error: '',
} as unknown as ProviderHub;

describe('ScheduledTasksSettings', () => {
  beforeEach(() => {
    window.localStorage.clear();
    apiMocks.workspaceGit.mockReset();
    apiMocks.confirm.mockReset();
    apiMocks.confirm.mockResolvedValue(true);
    apiMocks.workspaceGit.mockResolvedValue({
      repository: true,
      branch: 'main',
      upstream: 'origin/development',
      branches: ['main', 'origin/development', 'feature/alerts'],
      status: '',
      diff: '',
    });
  });

  it('registers Scheduled tasks in the Agents settings group and supports search', async () => {
    const entry = SETTINGS_REGISTRY.find(item => item.page === 'scheduled-tasks');
    expect(entry).toBeDefined();
    expect(entry?.label).toBe('Scheduled tasks');
    expect(entry?.group).toBe('Agents');

    const user = userEvent.setup();
    const onPage = vi.fn();
    render(<SettingsNavigation page="scheduled-tasks" onPage={onPage} />);

    const navButton = screen.getByRole('button', { name: 'Settings: Scheduled tasks' });
    expect(navButton).toHaveAttribute('aria-current', 'page');

    const search = screen.getByRole('searchbox');
    await user.type(search, 'scheduled tasks');
    expect(screen.getByRole('button', { name: 'Settings: Scheduled tasks' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Settings: Scheduled tasks' }));
    expect(onPage).toHaveBeenCalledWith('scheduled-tasks');
  });

  it('renders the scope bar, header, and empty state card matching the reference layout', () => {
    render(
      <ScheduledTasksSettings
        projects={projects}
        activeProjectId="proj-dynavec"
        activeProjectPath="/workspace/dynavec"
        nativeAvailable
        providerHub={mockHub}
      />,
    );

    expect(screen.getByText('Applying settings for')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Filter by project' })).toHaveTextContent('dynavec');
    expect(screen.getByText('across')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Filter by environment' })).toHaveTextContent('All environments');
    expect(screen.getByRole('heading', { name: 'Scheduled tasks' })).toBeVisible();
    expect(screen.getByRole('button', { name: /New task/i })).toBeVisible();
    expect(screen.getByText('No scheduled tasks')).toBeVisible();
    expect(screen.getByText('No tasks match this environment and project selection.')).toBeVisible();
  });

  it('opens the New task dialog, loads git branches, switches schedule modes, and creates a task', async () => {
    const user = userEvent.setup();
    const onStartInChat = vi.fn();
    render(
      <ScheduledTasksSettings
        projects={projects}
        activeProjectId="proj-dynavec"
        activeProjectPath="/workspace/dynavec"
        nativeAvailable
        providerHub={mockHub}
        onStartInChat={onStartInChat}
      />,
    );

    await user.click(screen.getByRole('button', { name: /New task/i }));

    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText(/Run a prompt automatically on an interval/i)).toBeVisible();

    await waitFor(() => {
      expect(apiMocks.workspaceGit).toHaveBeenCalledWith(undefined, '/workspace/dynavec');
      expect(within(dialog).getByRole('button', { name: 'Base branch' })).toHaveTextContent('From development (remote)');
    });

    expect(within(dialog).getByRole('button', { name: 'Runs on' })).toHaveTextContent('This computer');
    expect(within(dialog).getByRole('button', { name: 'Destination' })).toHaveTextContent('New thread each run');
    expect(within(dialog).getByText('Each run starts a new thread with the workspace and model below.')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Project' })).toHaveTextContent('dynavec');
    expect(within(dialog).getByRole('button', { name: 'Workspace' })).toHaveTextContent('Create a new worktree');
    expect(within(dialog).getByRole('button', { name: 'Model' })).toHaveTextContent('4 Hydrogen');

    // Validation requires Name and Prompt.
    await user.click(within(dialog).getByRole('button', { name: 'Create task' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a name for this task.');

    await user.type(within(dialog).getByLabelText('Name'), 'Check for Sentry issues');
    await user.type(
      within(dialog).getByLabelText('Prompt'),
      'Check open Sentry errors from the last hour and summarize top issues.',
    );

    // Choose a different model from the searchable popover.
    await user.click(within(dialog).getByRole('button', { name: 'Model' }));
    await user.click(within(dialog).getByRole('option', { name: /4 Carbon/i }));
    expect(within(dialog).getByRole('button', { name: 'Model' })).toHaveTextContent('4 Carbon');

    // Switch to Fixed time schedule.
    await user.click(within(dialog).getByRole('button', { name: 'Fixed time' }));
    expect(within(dialog).getByLabelText('At')).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: 'Create task' }));

    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument();
    expect(screen.getByText('Check for Sentry issues')).toBeVisible();
    expect(screen.getByText('Weekdays at 09:00')).toBeVisible();
    expect(screen.getByText('4 Carbon')).toBeVisible();

    // Persisted in localStorage.
    const saved = JSON.parse(window.localStorage.getItem(SCHEDULED_TASKS_STORAGE_KEY) ?? '[]');
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('Check for Sentry issues');
    expect(saved[0].baseBranch).toBe('origin/development');

    // Project scope filter hides the task on a different project.
    await user.click(screen.getByRole('button', { name: 'Filter by project' }));
    await user.click(screen.getByRole('option', { name: 'api-server' }));
    expect(screen.getByText('No scheduled tasks')).toBeVisible();

    // All projects brings it back.
    await user.click(screen.getByRole('button', { name: 'Filter by project' }));
    await user.click(screen.getByRole('option', { name: 'All projects' }));
    expect(screen.getByText('Check for Sentry issues')).toBeVisible();

    // Run launches the prompt in chat.
    await user.click(screen.getByRole('button', { name: 'Run Check for Sentry issues now' }));
    expect(onStartInChat).toHaveBeenCalledWith(
      'Check open Sentry errors from the last hour and summarize top issues.',
    );

    // Toggle pause and delete.
    const toggle = screen.getByRole('switch', { name: 'Enable Check for Sentry issues' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('Paused')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Delete Check for Sentry issues' }));
    await waitFor(() => {
      expect(apiMocks.confirm).toHaveBeenCalled();
      expect(screen.getByText('No scheduled tasks')).toBeVisible();
    });
  });

  it('prevents Escape inside the New task modal from bubbling to parent Settings modal', async () => {
    const user = userEvent.setup();
    const onParentEscape = vi.fn();
    render(
      <div
        onKeyDown={event => {
          if (event.key === 'Escape') onParentEscape();
        }}
      >
        <ScheduledTasksSettings
          projects={projects}
          activeProjectId="proj-dynavec"
          nativeAvailable={false}
          providerHub={mockHub}
        />
      </div>,
    );

    await user.click(screen.getByRole('button', { name: /New task/i }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(dialog).toBeVisible();

    // First Escape closes only an open dropdown menu, not the modal or parent.
    await user.click(within(dialog).getByRole('button', { name: 'Destination' }));
    expect(within(dialog).getByRole('listbox', { name: 'Task destination' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(within(dialog).queryByRole('listbox', { name: 'Task destination' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'New task' })).toBeVisible();
    expect(onParentEscape).not.toHaveBeenCalled();

    // Second Escape closes the modal without bubbling to parent.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument();
    expect(onParentEscape).not.toHaveBeenCalled();
  });

  it('supports editing an existing webhook task', async () => {
    const user = userEvent.setup();
    render(
      <ScheduledTasksSettings
        projects={projects}
        activeProjectId="proj-dynavec"
        nativeAvailable={false}
        providerHub={mockHub}
      />,
    );

    await user.click(screen.getByRole('button', { name: /New task/i }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    await user.type(within(dialog).getByLabelText('Name'), 'Deploy hook');
    await user.type(within(dialog).getByLabelText('Prompt'), 'Inspect the deploy logs.');
    await user.click(within(dialog).getByRole('button', { name: 'Webhook' }));
    expect(within(dialog).getByLabelText('Webhook endpoint preview')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Create task' }));

    expect(screen.getByText('Webhook trigger')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Edit Deploy hook' }));
    const editDialog = screen.getByRole('dialog', { name: 'Edit task' });
    const nameInput = within(editDialog).getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Production deploy hook');
    await user.click(within(editDialog).getByRole('button', { name: 'Save changes' }));

    expect(screen.getByText('Production deploy hook')).toBeVisible();
  });
});
