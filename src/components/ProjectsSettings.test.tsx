import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
import { setupCommand } from '../lib/newThreadPlace';
import { loadThreadSettings, resolveThreadSettings } from '../lib/threadSettings';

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

  const page = (extra: Partial<Parameters<typeof ProjectsSettings>[0]> = {}) => <ProjectsSettings projects={PROJECTS} activeProjectId="p1" workspaceIndex={WORKSPACE_INDEX}
    sources={{ hub: makeHub() }} onChooseWorkspace={vi.fn()} {...extra} />;

  it('starts at the open project and explains an empty list', () => {
    const { rerender } = render(page({ activeProjectId: 'p2' }));
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('lm-code');
    expect(screen.getByLabelText('Name')).toHaveValue('lm-code');
    expect(screen.getByText(/No actions yet/)).toBeVisible();
    rerender(page({ projects: [], activeProjectId: null }));
    expect(screen.getByText('No projects yet')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add project' })).toBeVisible();
  });

  it('renames a project once, and drops the text on Escape without closing settings', async () => {
    const onWorkspaceChange = vi.fn(), closeSettings = vi.fn();
    render(<div onKeyDown={closeSettings}>{page({ onWorkspaceChange })}</div>);
    const input = screen.getByLabelText('Name');
    input.focus();
    fireEvent.change(input, { target: { value: 'abandoned' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('dynavec');
    expect(closeSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'dynavec-app' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(onWorkspaceChange).toHaveBeenCalled());
    expect(apiMocks.saveProject).toHaveBeenCalledExactlyOnceWith({ id: 'p1', name: 'dynavec-app', path: '/home/papan/Desktop/Projects/dynavec' });
    fireEvent.change(input, { target: { value: ' ' } });
    fireEvent.blur(input);
    expect(await screen.findByRole('alert')).toHaveTextContent('A project needs a name.');
  });

  it('saves the icon, pin, model and place for new threads, and archives', async () => {
    const user = userEvent.setup();
    const { unmount } = render(page({ activeProjectId: 'p2' }));
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Terminal' }));
    await user.click(screen.getByRole('button', { name: 'Cobalt' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('switch', { name: 'Pin' }));
    await user.click(screen.getByRole('combobox', { name: 'Agent and model' }));
    await user.click(screen.getByRole('option', { name: '4 Helium' }));
    await user.click(screen.getByRole('combobox', { name: 'Reasoning effort' }));
    await user.click(screen.getByRole('option', { name: 'Medium' }));
    await user.click(screen.getByRole('radio', { name: 'New worktree' }));
    const saved = loadProjectSettingsMap();
    expect(saved.p2.icon).toEqual({ kind: 'icon', icon: 'terminal', tone: 'command' });
    expect(saved.p2.pinned).toBe(true);
    expect(saved.p2.newThreadModel).toMatchObject({ modelId: 'gemini-4-helium', effort: 'medium' });
    expect(resolveThreadSettings(loadThreadSettings(), 'p2').newThreadWorkspace).toBe('worktree');

    await user.click(screen.getByRole('combobox', { name: 'Project' }));
    await user.click(screen.getByRole('option', { name: /dynavec/ }));
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(loadProjectSettingsMap().p1.archived).toBe(true);
    expect(screen.getByRole('button', { name: 'Bring back' })).toBeVisible();
    unmount();
    render(<ProjectPicker projects={PROJECTS} activeProjectId="p2" projectName="lm-code" projectPath={PROJECTS[1].path} onSelectProject={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'lm-code' }));
    expect(screen.getByRole('option', { name: 'lm-code' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'dynavec' })).toBeNull();
  });

  it('adds an action with a recorded shortcut, edits it, and asks before removing it', async () => {
    const user = userEvent.setup();
    render(page());
    await user.click(screen.getByRole('button', { name: 'Add action' }));
    await user.type(screen.getByLabelText('Name', { selector: 'form input' }), 'Install');
    await user.type(screen.getByLabelText('Command'), 'npm ci');
    fireEvent.keyDown(screen.getByRole('button', { name: /Shortcut for this action/ }), { key: 'I', code: 'KeyI', ctrlKey: true, altKey: true });
    await user.click(screen.getByRole('checkbox', { name: /every new worktree/ }));
    await user.click(within(screen.getByRole('form', { name: 'New action' })).getByRole('button', { name: 'Add action' }));
    expect(loadProjectActions(PROJECTS[0].path)).toMatchObject([{ name: 'Install', command: 'npm ci', shortcut: 'mod+alt+i', setup: true }]);
    expect(setupCommand(PROJECTS[0].path)).toBe('npm ci');
    expect(screen.getByText('Runs in new worktrees')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Edit Install' }));
    const command = screen.getByLabelText('Command');
    await user.clear(command);
    await user.type(command, 'pnpm install{Enter}');
    expect(loadProjectActions(PROJECTS[0].path)[0]).toMatchObject({ command: 'pnpm install', shortcut: 'mod+alt+i' });
    await user.click(screen.getByRole('button', { name: 'Remove Install' }));
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(0);
  });

  it('remembers where new projects go', async () => {
    const user = userEvent.setup();
    render(page());
    await user.type(screen.getByLabelText('Folder for new projects'), '~/code{Enter}');
    await user.click(screen.getByRole('switch', { name: 'Sort clones by server and owner' }));
    expect(loadThreadSettings()).toMatchObject({ addProjectStartsIn: '~/code', defaults: { cloneIntoHostFolders: true } });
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
        sources={{}}
        onWorkspaceChange={onWorkspaceChange}
        onDeleteConversations={onDeleteConversations}
        onChooseWorkspace={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove…' }));

    await waitFor(() => expect(apiMocks.removeProject).toHaveBeenCalledWith('p1', ['conv-1']));
    expect(apiMocks.confirm).toHaveBeenCalled();
    expect(onDeleteConversations).toHaveBeenCalledWith(['conv-1'], true);
    expect(onWorkspaceChange).toHaveBeenCalled();
    expect(loadProjectSettingsMap().p1).toBeUndefined();
    expect(loadProjectActions(PROJECTS[0].path)).toHaveLength(0);
  });
});
