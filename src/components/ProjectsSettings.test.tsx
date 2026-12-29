import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Project, WorkspaceIndex } from '../lib/types';

const apiMocks = vi.hoisted(() => ({
  saveProject: vi.fn(),
  removeProject: vi.fn(),
  confirm: vi.fn(),
  open: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  api: {
    saveProject: apiMocks.saveProject,
    removeProject: apiMocks.removeProject,
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: apiMocks.confirm,
  open: apiMocks.open,
}));

import { ProjectsSettings } from './ProjectsSettings';
import { ProjectPicker } from './ProjectPicker';
import {
  PROJECT_SCRIPTS_STORAGE_KEY,
  PROJECT_SETTINGS_STORAGE_KEY,
  loadProjectActions,
  loadProjectSettingsMap,
} from '../lib/projectSettings';

const PROJECTS: Project[] = [
  { id: 'p1', name: 'dynavec', path: '/home/papan/Desktop/Projects/dynavec' },
  { id: 'p2', name: 'lm-code', path: '/home/papan/Desktop/Projects/lm-code' },
];

const WORKSPACE_INDEX: WorkspaceIndex = {
  projects: PROJECTS,
  tasks: {
    'conv-1': { projectId: 'p1', archived: false, pinned: false },
    'conv-2': { projectId: 'p2', archived: false, pinned: false },
  },
};

function makeHub(): ProviderHub {
  return {
    snapshot: {
      checkedAt: Date.now(),
      drivers: [],
      config: {
        defaultInstanceId: 'antigravity-main',
        projectOverrides: {},
        favorites: [],
        instances: [
          {
            id: 'antigravity-main',
            driver: 'antigravity',
            displayName: 'Antigravity',
            enabled: true,
            binaryPath: '',
            homePath: '',
            shadowHomePath: '',
            model: 'gemini-4-hydrogen',
            reasoningEffort: 'xhigh',
            approvalMode: 'ask',
            launchArgs: [],
            customModels: [],
            hiddenModels: [],
            env: [],
          },
        ],
      },
      statuses: [
        {
          instanceId: 'antigravity-main',
          driver: 'antigravity',
          displayName: 'Antigravity',
          installed: true,
          connected: true,
          enabled: true,
          isDefault: true,
          resolvedPath: null,
          version: null,
          protocol: 'cli',
          safetyNote: '',
          auth: { status: 'authenticated', method: null, email: null, planLabel: null, hint: '' },
          models: [
            {
              id: 'gemini-4-hydrogen',
              name: 'Gemini 4 Hydrogen',
              description: '',
              isDefault: true,
              hidden: false,
              isCustom: false,
              defaultEffort: 'xhigh',
              supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
            },
            {
              id: 'gemini-4-helium',
              name: 'Gemini 4 Helium',
              description: '',
              isDefault: false,
              hidden: false,
              isCustom: false,
              defaultEffort: 'high',
              supportedEfforts: ['medium', 'high', 'xhigh'],
            },
          ],
          supportedModes: [],
          error: null,
          checkedAt: Date.now(),
        },
      ],
    },
    setSnapshot: vi.fn(),
    refresh: vi.fn(),
    loading: false,
    error: '',
  };
}

describe('ProjectsSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    apiMocks.confirm.mockResolvedValue(true);
    apiMocks.saveProject.mockImplementation(async (project: Project) => ({
      ...WORKSPACE_INDEX,
      projects: WORKSPACE_INDEX.projects.map(p => (p.id === project.id ? project : p)),
    }));
    apiMocks.removeProject.mockImplementation(async (id: string) => ({
      ...WORKSPACE_INDEX,
      projects: WORKSPACE_INDEX.projects.filter(p => p.id !== id),
    }));
  });

  it('renders the full Projects settings layout with all sections and controls', () => {
    render(
      <ProjectsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        workspaceIndex={WORKSPACE_INDEX}
        providerHub={makeHub()}
        onChooseWorkspace={vi.fn()}
      />,
    );

    expect(screen.getByText('Applying settings for')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Select project' })).toHaveTextContent('dynavec');
    expect(screen.getByRole('button', { name: 'Select environment' })).toHaveTextContent('All environments');
    expect(
      screen.getByText("Can't find a setting? Keep this project picked above and hop to any other settings page."),
    ).toBeVisible();

    expect(screen.getByLabelText('Name')).toHaveValue('dynavec');
    expect(screen.getByText('Project icon')).toBeVisible();
    expect(screen.getByText('Automatic')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choose icon' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choose file' })).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Pin project' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeVisible();

    expect(screen.getByRole('heading', { name: 'New threads' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Model for new threads' })).toHaveTextContent('4 Hydrogen');
    expect(screen.getByRole('button', { name: 'Reasoning effort for new threads' })).toHaveTextContent('Extra');
    expect(screen.getByLabelText('Workspace')).toHaveValue('current');

    expect(screen.getByRole('heading', { name: 'Actions' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add action' })).toBeVisible();
    expect(screen.getByText('No actions configured.')).toBeVisible();

    expect(screen.getByRole('heading', { name: 'Checkouts' })).toBeVisible();
    expect(screen.getByText('/home/papan/Desktop/Projects/dynavec')).toBeVisible();
    expect(screen.getByLabelText('Grouping rule for dynavec')).toHaveValue('default');

    expect(screen.getByRole('heading', { name: 'Danger' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove project' })).toBeVisible();
  });

  it('renames the selected project through saveProject and notifies onWorkspaceChange', async () => {
    const onWorkspaceChange = vi.fn();
    render(
      <ProjectsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        workspaceIndex={WORKSPACE_INDEX}
        onWorkspaceChange={onWorkspaceChange}
        onChooseWorkspace={vi.fn()}
      />,
    );

    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'dynavec-app' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(apiMocks.saveProject).toHaveBeenCalledWith({
        id: 'p1',
        name: 'dynavec-app',
        path: '/home/papan/Desktop/Projects/dynavec',
      }),
    );
    expect(onWorkspaceChange).toHaveBeenCalled();
  });

  it('discards a renamed draft on Escape and keeps settings open, and saves once on Enter', async () => {
    const closeSettings = vi.fn();
    render(
      <div onKeyDown={closeSettings}>
        <ProjectsSettings projects={PROJECTS} activeProjectId="p1" workspaceIndex={WORKSPACE_INDEX} onWorkspaceChange={vi.fn()} onChooseWorkspace={vi.fn()} />
      </div>,
    );
    const input = screen.getByLabelText('Name');
    input.focus();
    fireEvent.change(input, { target: { value: 'abandoned' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('dynavec');
    expect(input).not.toHaveFocus();
    expect(closeSettings).not.toHaveBeenCalled();
    expect(apiMocks.saveProject).not.toHaveBeenCalled();
    input.focus();
    fireEvent.change(input, { target: { value: 'kept' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(apiMocks.saveProject).toHaveBeenCalledWith(expect.objectContaining({ name: 'kept' })));
    expect(apiMocks.saveProject).toHaveBeenCalledOnce();
  });

  it('persists icon, pin, archive, model, workspace, and grouping settings and syncs with ProjectPicker', () => {
    const { unmount } = render(
      <ProjectsSettings
        projects={PROJECTS}
        activeProjectId="p2"
        workspaceIndex={WORKSPACE_INDEX}
        providerHub={makeHub()}
        onChooseWorkspace={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose icon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cobalt' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Pin project' }));

    fireEvent.click(screen.getByRole('button', { name: 'Model for new threads' }));
    fireEvent.click(screen.getByRole('option', { name: '4 Helium' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reasoning effort for new threads' }));
    fireEvent.click(screen.getByRole('option', { name: 'Medium' }));

    fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'worktree' } });
    fireEvent.change(screen.getByLabelText('Grouping rule for lm-code'), { target: { value: 'separate' } });

    const saved = loadProjectSettingsMap();
    expect(saved.p2.icon).toEqual({ kind: 'icon', icon: 'terminal', tone: 'command' });
    expect(saved.p2.pinned).toBe(true);
    expect(saved.p2.newThreadModel?.modelId).toBe('gemini-4-helium');
    expect(saved.p2.newThreadModel?.effort).toBe('medium');
    expect(saved.p2.newThreadWorkspace).toBe('worktree');
    expect(saved.p2.groupingRule).toBe('separate');

    // Archive p1 and confirm ProjectPicker hides p1 while pinning p2 first.
    fireEvent.click(screen.getByRole('button', { name: 'Select project' }));
    fireEvent.click(screen.getByRole('option', { name: 'dynavec' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(loadProjectSettingsMap().p1.archived).toBe(true);
    expect(screen.getByRole('button', { name: 'Unarchive' })).toBeVisible();
    unmount();

    render(
      <ProjectPicker
        projects={PROJECTS}
        activeProjectId="p2"
        projectName="lm-code"
        projectPath={PROJECTS[1].path}
        onSelectProject={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'lm-code' }));
    expect(screen.getByRole('option', { name: 'lm-code' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'dynavec' })).toBeNull();
  });

  it('adds, edits, and removes project actions using the shared scripts storage key', () => {
    render(
      <ProjectsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        workspaceIndex={WORKSPACE_INDEX}
        onChooseWorkspace={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add action' }));
    fireEvent.change(screen.getByLabelText('Action name'), { target: { value: 'Run tests' } });
    fireEvent.change(screen.getByLabelText('Action command'), { target: { value: 'npm test' } });
    fireEvent.change(screen.getByLabelText('Action shortcut'), { target: { value: 'Ctrl+Shift+T' } });
    fireEvent.submit(screen.getByLabelText('Action name').closest('form')!);

    expect(screen.getByText('Run tests')).toBeVisible();
    expect(screen.getByText('npm test')).toBeVisible();
    expect(screen.getByText('Ctrl+Shift+T')).toBeVisible();
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(1);
    expect(window.localStorage.getItem(PROJECT_SCRIPTS_STORAGE_KEY)).toContain('npm test');

    fireEvent.click(screen.getByRole('button', { name: 'Edit Run tests' }));
    fireEvent.change(screen.getByLabelText('Action command'), { target: { value: 'npx vitest run' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }));
    expect(loadProjectActions(PROJECTS[0].path)[0].command).toBe('npx vitest run');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Run tests' }));
    expect(screen.getByText('No actions configured.')).toBeVisible();
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(0);
  });

  it('removes a project, deletes its threads, and clears stored project metadata', async () => {
    window.localStorage.setItem(
      PROJECT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ p1: { pinned: true } }),
    );
    window.localStorage.setItem(
      PROJECT_SCRIPTS_STORAGE_KEY,
      JSON.stringify({ [PROJECTS[0].path]: [{ id: 'a1', name: 'Build', command: 'npm run build' }] }),
    );
    const onDeleteConversations = vi.fn();
    const onWorkspaceChange = vi.fn();

    render(
      <ProjectsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        workspaceIndex={WORKSPACE_INDEX}
        onWorkspaceChange={onWorkspaceChange}
        onDeleteConversations={onDeleteConversations}
        onChooseWorkspace={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove project' }));

    await waitFor(() => expect(apiMocks.removeProject).toHaveBeenCalledWith('p1', ['conv-1']));
    expect(apiMocks.confirm).toHaveBeenCalled();
    expect(onDeleteConversations).toHaveBeenCalledWith(['conv-1'], true);
    expect(onWorkspaceChange).toHaveBeenCalled();
    expect(loadProjectSettingsMap().p1).toBeUndefined();
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(0);
  });
});
