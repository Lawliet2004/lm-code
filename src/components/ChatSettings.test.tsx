import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_SETTINGS_STORAGE_KEY,
  loadChatSettings,
} from '../lib/chatSettings';
import { SETTINGS_REGISTRY } from '../settings/registry';
import { ChatSettings } from './ChatSettings';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  api: {
    getPresentationMode: vi.fn(async () => ({
      defaultMode: 'auto',
      overrideMode: null,
      effectiveMode: 'auto',
    })),
    setPresentationMode: vi.fn(async () => {}),
  },
}));

const BASE_PREFS = {
  runtimePath: '',
  modelPath: '',
  projectorPath: '',
  temperature: 0.7,
  topP: 0.95,
  maxTokens: 2048,
  systemPrompt: 'Helpful assistant.',
  reasoningMode: 'auto' as const,
};

describe('ChatSettings', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CHAT_SETTINGS_STORAGE_KEY);
  });

  it('renders Composer, Follow-ups, Activity, and Screen reader sections matching the reference layout', async () => {
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Composer' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Follow-ups' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Screen reader' })).toBeVisible();

    expect(screen.getByRole('switch', { name: 'Rich text composer' })).toBeChecked();
    expect(screen.getByLabelText('Send shortcut')).toHaveValue('enter');
    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('switch', { name: 'Show skills in slash menu' })).toBeChecked();

    expect(screen.getByLabelText('Follow-up behavior')).toHaveValue('steer');
    expect(screen.getByLabelText('Tool calls in chat')).toHaveValue('all');
    expect(screen.getByLabelText('Screen reader announcements')).toHaveValue('status');
    expect(screen.getByRole('switch', { name: 'Screen reader window title' })).not.toBeChecked();

    expect(await screen.findByLabelText('Response presentation')).toBeVisible();
  });

  it('toggles the Advanced row inside Composer and persists all chat preferences', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('switch', { name: 'Rich text composer' }));
    fireEvent.change(screen.getByLabelText('Send shortcut'), { target: { value: 'modEnter' } });
    await user.click(screen.getByRole('switch', { name: 'Show skills in slash menu' }));
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.queryByRole('switch', { name: 'Show skills in slash menu' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Follow-up behavior'), { target: { value: 'queue' } });
    fireEvent.change(screen.getByLabelText('Tool calls in chat'), { target: { value: 'zen' } });
    fireEvent.change(screen.getByLabelText('Screen reader announcements'), {
      target: { value: 'everything' },
    });
    await user.click(screen.getByRole('switch', { name: 'Screen reader window title' }));

    expect(loadChatSettings()).toEqual({
      richTextComposer: false,
      sendShortcut: 'modEnter',
      showSkillsInSlashMenu: false,
      followUpBehavior: 'queue',
      toolCallsInChat: 'zen',
      screenReaderAnnouncements: 'everything',
      screenReaderWindowTitle: true,
    });

    unmount();
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole('switch', { name: 'Rich text composer' })).not.toBeChecked();
    expect(screen.getByLabelText('Send shortcut')).toHaveValue('modEnter');
    expect(screen.getByRole('switch', { name: 'Show skills in slash menu' })).not.toBeChecked();
    expect(screen.getByLabelText('Follow-up behavior')).toHaveValue('queue');
    expect(screen.getByLabelText('Tool calls in chat')).toHaveValue('zen');
    expect(screen.getByLabelText('Screen reader announcements')).toHaveValue('everything');
    expect(screen.getByRole('switch', { name: 'Screen reader window title' })).toBeChecked();
  });

  it('keeps API generation defaults accessible and saves changes', async () => {
    const onSave = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={onSave}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Generation defaults (API providers)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.change(screen.getByLabelText('Temperature'), { target: { value: '0.4' } });
    await user.click(screen.getByRole('button', { name: 'Save defaults' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0.4 }));
    expect(await screen.findByText('Chat generation defaults saved.')).toBeVisible();
  });

  it('indexes new Chat section keywords in the settings registry', () => {
    const entry = SETTINGS_REGISTRY.find(item => item.page === 'inference');
    expect(entry?.keywords).toContain('rich text');
    expect(entry?.keywords).toContain('follow-up');
    expect(entry?.keywords).toContain('tool calls');
    expect(entry?.keywords).toContain('screen reader');
  });

  it('lets the user change the default provider and model from Settings -> Chat', async () => {
    const onSetDefaultProvider = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
        providerHub={{
          snapshot: {
            checkedAt: 1,
            drivers: [],
            config: {
              defaultInstanceId: 'codex',
              projectOverrides: {},
              favorites: [],
              instances: [
                {
                  id: 'codex',
                  driver: 'codex',
                  displayName: 'ChatGPT',
                  enabled: true,
                  binaryPath: 'codex',
                  homePath: '',
                  shadowHomePath: '',
                  launchArgs: [],
                  env: [],
                  model: 'gpt-5.4',
                  reasoningEffort: '',
                  approvalMode: 'full-auto',
                  customModels: [],
                  hiddenModels: [],
                },
                {
                  id: 'antigravity',
                  driver: 'antigravity',
                  displayName: 'Antigravity',
                  enabled: true,
                  binaryPath: 'agy',
                  homePath: '',
                  shadowHomePath: '',
                  launchArgs: [],
                  env: [],
                  model: 'gemini-4-hydrogen',
                  reasoningEffort: '',
                  approvalMode: 'turbo',
                  customModels: [],
                  hiddenModels: [],
                },
              ],
            },
            statuses: [
              {
                instanceId: 'codex',
                driver: 'codex',
                displayName: 'ChatGPT',
                enabled: true,
                isDefault: true,
                installed: true,
                resolvedPath: '/usr/bin/codex',
                version: '1',
                protocol: 'App Server',
                safetyNote: '',
                auth: { status: 'authenticated', email: null, planLabel: 'ChatGPT', method: 'oauth', hint: '' },
                models: [
                  { id: 'gpt-5.4', name: 'GPT-5.4', description: '', isDefault: true, isCustom: false, hidden: false, supportedEfforts: [], defaultEffort: null },
                  { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', description: '', isDefault: false, isCustom: false, hidden: false, supportedEfforts: [], defaultEffort: null },
                ],
                supportedModes: ['default', 'full-auto'],
                checkedAt: 1,
                error: null,
                connected: true,
              },
              {
                instanceId: 'antigravity',
                driver: 'antigravity',
                displayName: 'Antigravity',
                enabled: true,
                isDefault: false,
                installed: true,
                resolvedPath: '/usr/bin/agy',
                version: '1',
                protocol: 'ACP',
                safetyNote: '',
                auth: { status: 'authenticated', email: null, planLabel: 'Google', method: 'google', hint: '' },
                models: [
                  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '', isDefault: true, isCustom: false, hidden: false, supportedEfforts: [], defaultEffort: null },
                ],
                supportedModes: ['default', 'auto', 'turbo'],
                checkedAt: 1,
                error: null,
                connected: true,
              },
            ],
          },
        }}
        onSetDefaultProvider={onSetDefaultProvider}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Default provider'), 'antigravity');
    expect(onSetDefaultProvider).toHaveBeenCalledWith('antigravity', { applyToDraft: true });

    await user.selectOptions(screen.getByLabelText('Default model'), 'gpt-5.4-mini');
    expect(onSetDefaultProvider).toHaveBeenCalledWith('codex', {
      modelId: 'gpt-5.4-mini',
      applyToDraft: true,
    });
  });
});
