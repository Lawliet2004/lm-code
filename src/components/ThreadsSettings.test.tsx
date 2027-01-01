import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Project, ProviderConnection } from '../lib/types';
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

const SMALL = { id: 'small', name: 'Small models', apiFormat: 'openai-chat-completions', baseUrl: 'https://models.example/v1', verified: true,
  models: [{ id: 'quick', contextLength: 32000, maxOutputTokens: 4000, toolSupport: 'supported' }] } as unknown as ProviderConnection;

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

  const page = (extra: Partial<Parameters<typeof ThreadsSettings>[0]> = {}) => <ThreadsSettings projects={PROJECTS} sources={{ hub: makeHub(), providers: [SMALL], preferredModel: undefined }} {...extra} />;
  async function pick(user: ReturnType<typeof userEvent.setup>, name: string, option: RegExp | string) {
    await user.click(screen.getByRole('combobox', { name }));
    await user.click(screen.getByRole('option', { name: option }));
  }

  it('changes the defaults for every project, and resets them', async () => {
    const user = userEvent.setup();
    const onSetDefault = vi.fn(async () => {});
    render(page({ onSetDefault }));
    expect(screen.getByRole('combobox', { name: 'Agent and model' })).toHaveTextContent('4 Hydrogen');
    await pick(user, 'Agent and model', '6 Luna');
    expect(onSetDefault).toHaveBeenCalledWith('antigravity-main', { modelId: 'gemini-6-luna', applyToDraft: true });
    await pick(user, 'Permissions', /Ask for approval/);
    await user.click(screen.getByRole('radio', { name: 'Ask each time' }));
    await pick(user, 'Show answers', /finished paragraphs/);
    await user.click(screen.getByRole('switch', { name: 'Continue when the limit resets' }));
    const saved = loadThreadSettings();
    expect(saved.defaults).toMatchObject({ newThreadPermissions: 'ask', newThreadWorkspace: 'ask', responseStreaming: 'paragraphs' });
    expect(saved.resumeAfterUsageLimits).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Reset show answers to default' }));
    expect(loadThreadSettings().defaults.responseStreaming).toBe('token');
  });

  it('gives one project its own values and takes them back', async () => {
    const user = userEvent.setup();
    render(page());
    await pick(user, 'Project', /lm-code/);
    await pick(user, 'Agent and model', '6 Luna');
    await pick(user, 'Reasoning effort', 'High');
    const days = screen.getByRole('spinbutton', { name: 'Days before a quiet thread settles' });
    await user.clear(days);
    await user.type(days, '14{Enter}');
    await user.click(screen.getByRole('switch', { name: 'Keep threads with an open pull request' }));
    expect(loadProjectSettingsMap().p2.newThreadModel).toMatchObject({ instanceId: 'antigravity-main', modelId: 'gemini-6-luna', effort: 'high' });
    expect(resolveThreadSettings(loadThreadSettings(), 'p2')).toMatchObject({ autoSettleInactiveDays: 14, keepThreadsWithPr: true });
    expect(resolveThreadSettings(loadThreadSettings(), 'p1').autoSettleInactiveDays).toBe(7);
    expect(screen.getAllByText('Set for this project')).toHaveLength(3);
    for (const button of screen.getAllByRole('button', { name: 'Use the same as all projects' })) await user.click(button);
    expect(screen.queryByText('Set for this project')).toBeNull();
    expect(loadThreadSettings().overrides.p2).toBeUndefined();
    expect(loadProjectSettingsMap().p2.newThreadModel ?? null).toBeNull();
  });

  it('names threads with an API model, and offers no agent for it', async () => {
    const user = userEvent.setup();
    render(page());
    await user.click(screen.getByRole('combobox', { name: 'Model for names' }));
    expect(screen.queryByRole('option', { name: /Luna/ })).toBeNull();
    await user.click(screen.getByRole('option', { name: /quick/i }));
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: ' Start with a verb. ' } });
    fireEvent.blur(screen.getByLabelText('Instructions'));
    expect(loadThreadSettings().defaults).toMatchObject({ textGenerationModel: { instanceId: 'lmcode', providerId: 'small', modelId: 'quick' }, titleInstructions: 'Start with a verb.' });
    await user.click(screen.getByRole('switch', { name: 'Name threads automatically' }));
    expect(screen.getByRole('combobox', { name: 'Model for names' })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: 'Longest name' })).toBeDisabled();
  });

  it('keeps the choice of a new worktree that older versions saved with the project', () => {
    window.localStorage.setItem(PROJECT_SETTINGS_STORAGE_KEY, JSON.stringify({ p1: { newThreadWorkspace: 'worktree' }, p2: { newThreadWorkspace: 'current' } }));
    window.localStorage.setItem(THREAD_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 2, defaults: {}, overrides: { p1: { keepThreadsWithPr: true } } }));
    expect(loadThreadSettings().overrides).toEqual({ p1: { newThreadWorkspace: 'worktree', keepThreadsWithPr: true } });
  });
});
