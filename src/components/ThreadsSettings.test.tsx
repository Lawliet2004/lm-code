import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Project } from '../lib/types';
import {
  PROJECT_SETTINGS_STORAGE_KEY,
  loadProjectSettingsMap,
} from '../lib/projectSettings';
import {
  THREAD_SETTINGS_STORAGE_KEY,
  loadThreadSettings,
  resolveThreadSettings,
} from '../lib/threadSettings';
import { SETTINGS_REGISTRY } from '../settings/registry';
import { SettingsNavigation } from './SettingsNavigation';
import { ThreadsSettings } from './ThreadsSettings';

const PROJECTS: Project[] = [
  { id: 'p1', name: 'dynavec', path: '/home/papan/Desktop/Projects/dynavec' },
  { id: 'p2', name: 'lm-code', path: '/home/papan/Desktop/Projects/lm-code' },
];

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
              id: 'gemini-6-luna',
              name: 'Gemini 6 Luna',
              description: '',
              isDefault: false,
              hidden: false,
              isCustom: false,
              defaultEffort: 'low',
              supportedEfforts: ['low', 'medium', 'high'],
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
    saveConfig: vi.fn(),
    loading: false,
    error: '',
    defaultAccount: undefined,
    connectedAccounts: [],
  } as unknown as ProviderHub;
}

describe('ThreadsSettings', () => {
  beforeEach(() => {
    window.localStorage.removeItem(PROJECT_SETTINGS_STORAGE_KEY);
    window.localStorage.removeItem(THREAD_SETTINGS_STORAGE_KEY);
  });

  it('registers Threads in the Agents settings group right after Connected agents and supports search', async () => {
    const entry = SETTINGS_REGISTRY.find(item => item.page === 'threads');
    expect(entry).toBeDefined();
    expect(entry?.label).toBe('Threads');
    expect(entry?.group).toBe('Agents');

    const agentPages = SETTINGS_REGISTRY.filter(item => item.group === 'Agents').map(item => item.page);
    expect(agentPages.indexOf('threads')).toBe(agentPages.indexOf('harnesses') + 1);

    const user = userEvent.setup();
    const onPage = vi.fn();
    render(<SettingsNavigation page="threads" onPage={onPage} />);

    expect(screen.getByRole('button', { name: 'Settings: Threads' })).toHaveAttribute('aria-current', 'page');

    const search = screen.getByRole('searchbox');
    await user.type(search, 'auto-settle');
    expect(screen.getByRole('button', { name: 'Settings: Threads' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Settings: Threads' }));
    expect(onPage).toHaveBeenCalledWith('threads');
  });

  it('renders the scope bar and all five sections matching the reference layout', () => {
    render(
      <ThreadsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        accessMode="fullAccess"
        providerHub={makeHub()}
      />,
    );

    expect(screen.getByText('Applying settings for')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Select project' })).toHaveTextContent('dynavec');
    expect(screen.getByRole('button', { name: 'Select environment' })).toHaveTextContent('All environments');

    expect(screen.getByRole('heading', { name: 'New projects' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'New threads' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Usage limits' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Auto-settle' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Text generation' })).toBeVisible();

    expect(screen.getByPlaceholderText('~/')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Model for new threads' })).toHaveTextContent('4 Hydrogen');
    expect(screen.getByRole('button', { name: 'Reasoning effort for new threads' })).toHaveTextContent('Extra');
    expect(screen.getByRole('button', { name: 'Permissions for new threads' })).toHaveTextContent('Full access');
    expect(screen.getByLabelText('Workspace')).toHaveValue('current');

    expect(screen.getByRole('switch', { name: 'Auto-settle merged threads' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Auto-settle inactive threads' })).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: 'Days of inactivity before auto-settle' })).toHaveValue(7);
    expect(screen.getByRole('switch', { name: 'Keep threads with a PR' })).not.toBeChecked();

    expect(screen.getByRole('button', { name: 'Text generation effort and speed' })).toHaveTextContent('Low · Standard');
    expect(screen.getByPlaceholderText('Keep titles to a few words. Lead with the main subject.')).toBeVisible();
    expect(screen.getByLabelText('Response streaming')).toHaveValue('paragraphs');
    expect(screen.getByText('Each paragraph or code block appears as soon as it is complete.')).toBeVisible();
  });

  it('persists global settings, project overrides, and syncs new-thread defaults with projectSettings', () => {
    const { unmount } = render(
      <ThreadsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        accessMode="fullAccess"
        providerHub={makeHub()}
      />,
    );

    // Global settings
    fireEvent.change(screen.getByPlaceholderText('~/'), { target: { value: '~/code' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Resume after usage limits' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Snooze until limits reset' }));

    // Project-scoped New projects / New threads
    fireEvent.click(screen.getByRole('switch', { name: 'Clone into host folders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Model for new threads' }));
    fireEvent.click(screen.getByRole('option', { name: '6 Luna' }));
    fireEvent.click(screen.getByRole('button', { name: 'Permissions for new threads' }));
    fireEvent.click(screen.getByRole('option', { name: /Ask for approval/ }));
    fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'worktree' } });

    // Auto-settle
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Days of inactivity before auto-settle' }), {
      target: { value: '14' },
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Keep threads with a PR' }));

    // Text generation
    fireEvent.click(screen.getByRole('button', { name: 'Text generation model' }));
    fireEvent.click(screen.getByRole('option', { name: '6 Luna' }));
    fireEvent.click(screen.getByRole('button', { name: 'Text generation effort and speed' }));
    fireEvent.click(screen.getByRole('option', { name: 'Fast' }));
    fireEvent.change(screen.getByPlaceholderText('Keep titles to a few words. Lead with the main subject.'), {
      target: { value: 'Start with a verb.' },
    });
    fireEvent.change(screen.getByLabelText('Response streaming'), { target: { value: 'token' } });
    expect(screen.getByText('Text appears incrementally as tokens are generated.')).toBeVisible();

    // Advanced panel
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-generate thread titles' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Max title length' }), { target: { value: '48' } });

    const savedThreads = loadThreadSettings();
    expect(savedThreads.addProjectStartsIn).toBe('~/code');
    expect(savedThreads.resumeAfterUsageLimits).toBe(true);
    expect(savedThreads.snoozeUntilLimitsReset).toBe(true);

    const p1 = resolveThreadSettings(savedThreads, 'p1');
    expect(p1.cloneIntoHostFolders).toBe(true);
    expect(p1.newThreadPermissions).toBe('ask');
    expect(p1.autoSettleInactiveDays).toBe(14);
    expect(p1.keepThreadsWithPr).toBe(true);
    expect(p1.textGenerationModel?.modelId).toBe('gemini-6-luna');
    expect(p1.textGenerationModel?.tier).toBe('fast');
    expect(p1.autoGenerateTitles).toBe(false);
    expect(p1.maxTitleLength).toBe(48);
    expect(p1.titleInstructions).toBe('Start with a verb.');
    expect(p1.responseStreaming).toBe('token');

    // Shared fields synced into projectSettings
    const savedProjects = loadProjectSettingsMap();
    expect(savedProjects.p1.newThreadModel?.modelId).toBe('gemini-6-luna');
    expect(savedProjects.p1.newThreadWorkspace).toBe('worktree');

    // Reset override via layers badge
    fireEvent.click(screen.getByRole('button', { name: 'Reset Keep threads with a PR override for dynavec' }));
    expect(loadThreadSettings().overrides.p1?.keepThreadsWithPr).toBeUndefined();

    // Switch project — p2 inherits defaults
    fireEvent.click(screen.getByRole('button', { name: 'Select project' }));
    fireEvent.click(screen.getByRole('option', { name: 'lm-code' }));
    expect(screen.getByRole('spinbutton', { name: 'Days of inactivity before auto-settle' })).toHaveValue(7);
    expect(screen.getByLabelText('Response streaming')).toHaveValue('paragraphs');

    // Remount back on p1 and verify persistence
    unmount();
    render(
      <ThreadsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        accessMode="fullAccess"
        providerHub={makeHub()}
      />,
    );
    expect(screen.getByPlaceholderText('~/')).toHaveValue('~/code');
    expect(screen.getByRole('spinbutton', { name: 'Days of inactivity before auto-settle' })).toHaveValue(14);
    expect(screen.getByRole('button', { name: 'Text generation effort and speed' })).toHaveTextContent('Low · Fast');
    expect(screen.getByLabelText('Response streaming')).toHaveValue('token');
  });

  it('handles zero projects by editing global defaults and disabling project-only fields', () => {
    render(
      <ThreadsSettings
        projects={[]}
        activeProjectId={null}
        accessMode="ask"
        providerHub={makeHub()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Select project' })).toHaveTextContent('All projects');
    expect(screen.getByRole('button', { name: 'Model for new threads' })).toBeDisabled();
    expect(screen.getByLabelText('Workspace')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Permissions for new threads' })).toHaveTextContent('Ask for approval');

    fireEvent.change(screen.getByLabelText('Response streaming'), { target: { value: 'complete' } });
    expect(loadThreadSettings().defaults.responseStreaming).toBe('complete');
    expect(screen.getByText('Wait until the full response completes before displaying it.')).toBeVisible();
  });

  it('disables inactive days input when auto-settle inactive threads is turned off and resets text gen overrides', () => {
    render(
      <ThreadsSettings
        projects={PROJECTS}
        activeProjectId="p1"
        accessMode="fullAccess"
        providerHub={makeHub()}
      />,
    );

    const inactiveToggle = screen.getByRole('switch', { name: 'Auto-settle inactive threads' });
    const daysInput = screen.getByRole('spinbutton', { name: 'Days of inactivity before auto-settle' });
    expect(daysInput).toBeEnabled();
    fireEvent.click(inactiveToggle);
    expect(daysInput).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('Keep titles to a few words. Lead with the main subject.'), {
      target: { value: 'Short noun phrase.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset text generation overrides' }));
    expect(screen.getByPlaceholderText('Keep titles to a few words. Lead with the main subject.')).toHaveValue('');
  });
});
