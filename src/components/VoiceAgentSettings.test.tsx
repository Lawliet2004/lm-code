import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { VoiceAgentAuthStatus, VoiceAgentConfig, VoiceStateSnapshot } from '../lib/types';

const apiMocks = vi.hoisted(() => ({
  voiceAgentGetConfig: vi.fn(),
  voiceAgentSaveConfig: vi.fn(),
  voiceAgentAuthStatus: vi.fn(),
  voiceAgentStartAuth: vi.fn(),
  voiceAgentDisconnectAuth: vi.fn(),
  voiceAgentListMicrophones: vi.fn(),
  voiceAgentTestMicrophone: vi.fn(),
  voiceAgentSetShortcutCapture: vi.fn(),
  voiceAgentTrigger: vi.fn(),
  voiceAgentCancel: vi.fn(),
  voiceAgentClearLastSession: vi.fn(),
  onVoiceAuth: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: apiMocks,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { VoiceAgentSettings } from './VoiceAgentSettings';

const BASE_CONFIG: VoiceAgentConfig = {
  enabled: true,
  keepRunningInBackground: true,
  authSource: 'auto',
  codexAuthPath: '',
  microphone: '',
  language: '',
  removeFillerWords: false,
  shortcutNew: 'Shift+Super',
  shortcutFollowup: 'Alt+Super',
  holdToTalk: true,
  targetInstanceId: 'antigravity',
  targetModel: 'gemini-4-hydrogen',
  targetReasoningEffort: 'medium',
  targetApprovalMode: 'auto',
  defaultWorkspace: '/home/papan/Desktop/Projects',
  smartProjectRouting: true,
  busyFollowupBehavior: 'queue',
  desktopNotifications: true,
  pillPosition: 'bottom',
  pillStyle: 'standard',
  pillSize: 'regular',
  pillSurface: 'charcoal',
  pillWaveform: 'bars',
  pillLiveTranscript: false,
  lastVoiceConversationId: 'conv-1',
};

const BASE_AUTH: VoiceAgentAuthStatus = {
  connected: true,
  sourceLabel: 'Voice Agent ChatGPT sign-in',
  authPath: '/home/papan/.local/share/app.lmcode.desktop/voice-codex/auth.json',
  accountEmail: 'papan@example.com',
  planType: 'free',
  expiresAt: null,
  codexInstalled: true,
  codexPath: '/home/papan/.local/bin/codex',
  codexInstances: [],
  loginInProgress: false,
  detail: 'papan@example.com · Voice Agent ChatGPT sign-in',
};

const BASE_STATE: VoiceStateSnapshot = {
  phase: 'idle',
  action: null,
  handsFree: false,
  provisional: false,
  audioLevel: 0,
  liveTranscript: '',
  statusLabel: '',
  detail: '',
  error: null,
  lastConversationId: 'conv-1',
  lastConversationTitle: 'Check Dynavec PRs',
  queuedFollowups: 0,
  shortcutBackend: 'KDE Global Shortcuts + Wayland Keystate',
  shortcutCanHold: true,
  shortcutNewError: null,
  shortcutFollowupError: null,
  pill: {
    position: 'bottom',
    style: 'standard',
    size: 'regular',
    surface: 'charcoal',
    waveform: 'bars',
    liveTranscript: false,
  },
  updatedAt: 1,
};

const MOCK_HUB = {
  snapshot: {
    config: {
      defaultInstanceId: 'antigravity',
      instances: [
        {
          id: 'antigravity',
          driver: 'antigravity',
          displayName: 'Antigravity 1',
          enabled: true,
          binaryPath: '',
          homePath: '~/.gemini',
          shadowHomePath: '',
          model: 'gemini-4-hydrogen',
          reasoningEffort: 'medium',
          approvalMode: 'auto',
          launchArgs: [],
          env: [],
          customModels: [],
          hiddenModels: [],
        },
      ],
      favorites: [],
      projectOverrides: {},
    },
    drivers: [
      {
        kind: 'antigravity',
        displayName: 'Antigravity',
        shortDescription: '',
        protocolLabel: 'ACP',
        defaultBinary: 'agy',
        defaultHomeDir: '~/.gemini',
        supportsMultipleInstances: true,
        supportsShadowHome: false,
        supportsInAppAuth: true,
        featured: true,
        safetyNote: '',
        runtimeFields: [],
        envFields: [],
      },
    ],
    statuses: [
      {
        instanceId: 'antigravity',
        driver: 'antigravity',
        displayName: 'Antigravity 1',
        enabled: true,
        isDefault: true,
        installed: true,
        resolvedPath: '/home/papan/.local/bin/agy',
        version: '1.5.24',
        protocol: 'ACP',
        safetyNote: '',
        auth: {
          status: 'authenticated',
          email: null,
          planLabel: null,
          method: 'google',
          hint: '',
        },
        models: [
          {
            id: 'gemini-4-hydrogen',
            name: 'Gemini 4 Hydrogen',
            description: '',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
          },
        ],
        supportedModes: ['default', 'auto', 'turbo'],
        checkedAt: 1,
        connected: true,
        error: null,
      },
    ],
    checkedAt: 1,
  },
} as unknown as ProviderHub;

describe('VoiceAgentSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.voiceAgentGetConfig.mockResolvedValue(BASE_CONFIG);
    apiMocks.voiceAgentSaveConfig.mockImplementation(async (cfg: VoiceAgentConfig) => cfg);
    apiMocks.voiceAgentAuthStatus.mockResolvedValue(BASE_AUTH);
    apiMocks.voiceAgentListMicrophones.mockResolvedValue([
      { id: '', label: 'System default microphone', isDefault: true },
    ]);
    apiMocks.voiceAgentStartAuth.mockResolvedValue('Browser opened for ChatGPT sign-in.');
    apiMocks.voiceAgentSetShortcutCapture.mockResolvedValue(undefined);
  });

  it('returns a switch to its saved state when saving fails, and reports a failed test run', async () => {
    render(<VoiceAgentSettings nativeAvailable providerHub={MOCK_HUB} voiceState={BASE_STATE} />);
    await screen.findByText('ChatGPT voice-to-text ready');
    const toggle = screen.getAllByRole('checkbox')[0] as HTMLInputElement;
    const before = toggle.checked;
    apiMocks.voiceAgentSaveConfig.mockRejectedValueOnce(new Error('disk full'));
    fireEvent.click(toggle);
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    expect(toggle.checked).toBe(before);
    apiMocks.voiceAgentTrigger.mockRejectedValueOnce(new Error('microphone busy'));
    fireEvent.click(screen.getByRole('button', { name: /Test new task/ }));
    expect(await screen.findByText('microphone busy')).toBeInTheDocument();
  });

  it('loads configuration, shows ChatGPT auth & KDE backend, and persists model/effort updates', async () => {
    render(
      <VoiceAgentSettings
        nativeAvailable
        providerHub={MOCK_HUB}
        voiceState={BASE_STATE}
      />,
    );

    expect(await screen.findByText('ChatGPT voice-to-text ready')).toBeInTheDocument();
    expect(screen.getByText('KDE Global Shortcuts + Wayland Keystate')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'New agent task shortcut: Shift+Super' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Follow-up shortcut: Alt+Super' })).toBeInTheDocument();
    expect(screen.getByText('Check Dynavec PRs')).toBeInTheDocument();

    const effortSelect = screen.getByLabelText('Reasoning effort') as HTMLSelectElement;
    expect(effortSelect.value).toBe('medium');

    fireEvent.change(effortSelect, { target: { value: 'high' } });
    await waitFor(() => {
      expect(apiMocks.voiceAgentSaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          targetInstanceId: 'antigravity',
          targetModel: 'gemini-4-hydrogen',
          targetReasoningEffort: 'high',
        }),
      );
    });
  });

  it('switches pill preview tabs and keeps style, color, size, and waveform independent', async () => {
    render(
      <VoiceAgentSettings
        nativeAvailable
        providerHub={MOCK_HUB}
        voiceState={BASE_STATE}
      />,
    );

    await screen.findByText('ChatGPT voice-to-text ready');
    fireEvent.click(screen.getByRole('tab', { name: 'Follow-up' }));
    expect(screen.getByText('Follow-up · Check Dynavec PRs')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Hands-free' }));
    expect(screen.getByText('Hands-free', { selector: '.voice-pill-hf-tag' })).toBeInTheDocument();

    // Picking a color updates only pillSurface and leaves style intact.
    fireEvent.click(screen.getByRole('radio', { name: 'Cobalt' }));
    await waitFor(() => {
      expect(apiMocks.voiceAgentSaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({ pillSurface: 'cobalt', pillStyle: 'standard' }),
      );
    });

    // Picking Live text updates pillStyle + pillLiveTranscript without overwriting color.
    fireEvent.click(screen.getByRole('radio', { name: /Live text/i }));
    await waitFor(() => {
      expect(apiMocks.voiceAgentSaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          pillStyle: 'transcript',
          pillLiveTranscript: true,
          pillSurface: 'cobalt',
        }),
      );
    });

    // Picking Small pill switches to minimal style while preserving color.
    fireEvent.click(screen.getByRole('radio', { name: /Small pill/i }));
    await waitFor(() => {
      expect(apiMocks.voiceAgentSaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          pillStyle: 'minimal',
          pillLiveTranscript: false,
          pillSurface: 'cobalt',
        }),
      );
    });

    // Size scales independently of style.
    fireEvent.click(screen.getByRole('radio', { name: 'Large' }));
    await waitFor(() => {
      expect(apiMocks.voiceAgentSaveConfig).toHaveBeenCalledWith(
        expect.objectContaining({ pillSize: 'large', pillStyle: 'minimal' }),
      );
    });
  });

  it('surfaces shortcut conflict errors and launches ChatGPT sign-in', async () => {
    render(
      <VoiceAgentSettings
        nativeAvailable
        providerHub={MOCK_HUB}
        voiceState={{
          ...BASE_STATE,
          shortcutNewError: '`Ctrl+Super` is already assigned to Revoice (dictate).',
        }}
      />,
    );

    await screen.findByText('ChatGPT voice-to-text ready');
    expect(
      screen.getByText('`Ctrl+Super` is already assigned to Revoice (dictate).'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reconnect ChatGPT/i }));
    await waitFor(() => {
      expect(apiMocks.voiceAgentStartAuth).toHaveBeenCalledTimes(1);
    });
  });
});
