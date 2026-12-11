import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HarnessConnectorsSettings } from './HarnessConnectorsSettings';
import type { ProviderHubSnapshot } from '../lib/types';

const mocks = vi.hoisted(() => ({
  getProviderHubSnapshot: vi.fn(),
  saveProviderHubConfig: vi.fn(),
  upsertProviderInstance: vi.fn(),
  testProviderInstance: vi.fn(),
  openProviderAuthTerminal: vi.fn(),
  onProviderAuth: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(async () => {}),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    getProviderHubSnapshot: mocks.getProviderHubSnapshot,
    saveProviderHubConfig: mocks.saveProviderHubConfig,
    upsertProviderInstance: mocks.upsertProviderInstance,
    testProviderInstance: mocks.testProviderInstance,
    openProviderAuthTerminal: mocks.openProviderAuthTerminal,
    onProviderAuth: mocks.onProviderAuth,
  },
}));

const sampleSnapshot: ProviderHubSnapshot = {
  checkedAt: Date.now(),
  drivers: [
    {
      kind: 'codex',
      displayName: 'Codex',
      shortDescription: 'Codex CLI',
      protocolLabel: 'App Server',
      defaultBinary: 'codex',
      defaultHomeDir: '~/.codex',
      supportsMultipleInstances: true,
      supportsShadowHome: true,
      supportsInAppAuth: true,
      featured: true,
      safetyNote: 'Connects via official `codex app-server`.',
      runtimeFields: [],
      envFields: [],
    },
    {
      kind: 'antigravity',
      displayName: 'Antigravity',
      shortDescription: 'Antigravity CLI',
      protocolLabel: 'ACP',
      defaultBinary: 'agy',
      defaultHomeDir: '~/.gemini',
      supportsMultipleInstances: true,
      supportsShadowHome: false,
      supportsInAppAuth: true,
      featured: true,
      safetyNote: 'Connects via official `agy acp --stdio`.',
      runtimeFields: [],
      envFields: [],
    },
  ],
  config: {
    defaultInstanceId: 'codex',
    projectOverrides: {},
    favorites: [],
    instances: [
      {
        id: 'codex',
        driver: 'codex',
        displayName: 'Codex',
        enabled: true,
        binaryPath: '',
        homePath: '',
        shadowHomePath: '',
        launchArgs: [],
        env: [],
        model: 'gpt-6-luna',
        reasoningEffort: 'high',
        approvalMode: 'default',
        customModels: [],
        hiddenModels: [],
      },
      {
        id: 'antigravity',
        driver: 'antigravity',
        displayName: 'Antigravity',
        enabled: true,
        binaryPath: '',
        homePath: '',
        shadowHomePath: '',
        launchArgs: [],
        env: [],
        model: '',
        reasoningEffort: '',
        approvalMode: 'default',
        customModels: [],
        hiddenModels: [],
      },
    ],
  },
  statuses: [
    {
      instanceId: 'codex',
      driver: 'codex',
      displayName: 'Codex',
      enabled: true,
      isDefault: true,
      installed: true,
      resolvedPath: '/home/user/.local/bin/codex',
      version: '0.174.0',
      protocol: 'App Server',
      safetyNote: 'Connects via official `codex app-server`.',
      auth: {
        status: 'authenticated',
        email: 'dev@example.com',
        planLabel: 'ChatGPT Free',
        method: 'oauth',
        hint: 'ChatGPT Free',
      },
      models: [
        {
          id: 'gpt-6-luna',
          name: 'GPT-6-Luna',
          description: 'Flagship Codex model.',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'medium',
        },
        {
          id: 'gpt-5.6-luna',
          name: 'GPT-5.6-Luna',
          description: 'Balanced agentic coding model.',
          isDefault: false,
          isCustom: false,
          hidden: false,
          supportedEfforts: ['low', 'medium', 'high'],
          defaultEffort: 'medium',
        },
      ],
      supportedModes: ['default', 'plan', 'auto-edit', 'full-auto'],
      checkedAt: Date.now(),
      error: null,
    },
    {
      instanceId: 'antigravity',
      driver: 'antigravity',
      displayName: 'Antigravity',
      enabled: true,
      isDefault: false,
      installed: true,
      resolvedPath: '/home/user/.local/bin/agy',
      version: '1.5.24',
      protocol: 'ACP',
      safetyNote: 'Connects via official `agy acp --stdio`.',
      auth: {
        status: 'authenticated',
        email: null,
        planLabel: 'Google account',
        method: 'oauth',
        hint: 'Google account',
      },
      models: [
        {
          id: 'gemini-4-hydrogen',
          name: 'Gemini 4 Hydrogen',
          description: 'Default Antigravity model.',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: ['low', 'medium', 'high'],
          defaultEffort: 'high',
        },
      ],
      supportedModes: ['default'],
      checkedAt: Date.now(),
      error: null,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProviderHubSnapshot.mockResolvedValue(sampleSnapshot);
  mocks.onProviderAuth.mockResolvedValue(() => {});
  mocks.saveProviderHubConfig.mockImplementation(async cfg => cfg);
  mocks.upsertProviderInstance.mockImplementation(async inst => ({
    ...sampleSnapshot,
    config: {
      ...sampleSnapshot.config,
      instances: sampleSnapshot.config.instances.map(i => (i.id === inst.id ? inst : i)),
    },
  }));
  mocks.testProviderInstance.mockResolvedValue({
    instanceId: 'antigravity',
    driver: 'antigravity',
    ok: true,
    resolvedPath: '/home/user/.local/bin/agy',
    version: '1.5.24',
    message: 'Ready (1.5.24, ACP · 1 model). Google account',
  });
  mocks.openProviderAuthTerminal.mockResolvedValue({
    instanceId: 'codex',
    flowId: null,
    phase: 'waiting',
    authUrl: null,
    deviceCode: null,
    command: 'codex login',
    message: 'Opened konsole to sign in to Codex.',
    outputLines: [],
    updatedAt: Date.now(),
  });
});

describe('HarnessConnectorsSettings', () => {
  it('delegates to ProviderSettingsPanel, updates models/favorites/terminal sign-in, and notifies onChanged', async () => {
    const onChanged = vi.fn();
    render(<HarnessConnectorsSettings onChanged={onChanged} />);

    expect(await screen.findByRole('heading', { name: 'Connections' })).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();

    // Favorite a live Codex model
    await userEvent.click(screen.getByRole('button', { name: 'Add GPT-6-Luna to favorites' }));
    await waitFor(() => {
      expect(mocks.saveProviderHubConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          favorites: [{ instanceId: 'codex', modelId: 'gpt-6-luna' }],
        }),
      );
    });

    // Add a custom model to Codex
    await userEvent.type(screen.getByLabelText('Codex custom model ID'), 'gpt-custom-pro');
    await userEvent.type(screen.getByLabelText('Codex custom model name'), 'GPT Custom Pro');
    await userEvent.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(mocks.upsertProviderInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'codex',
          customModels: [{ id: 'gpt-custom-pro', name: 'GPT Custom Pro' }],
        }),
      );
    });

    // Launch terminal sign-in
    await userEvent.click(screen.getByRole('button', { name: 'Terminal sign-in' }));
    await waitFor(() => {
      expect(mocks.openProviderAuthTerminal).toHaveBeenCalledWith('codex');
    });
    expect((await screen.findAllByText(/Opened konsole to sign in/)).length).toBeGreaterThanOrEqual(1);

    // Switch to Antigravity and test CLI
    await userEvent.click(screen.getByRole('button', { name: /Antigravity/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Test CLI' }));
    await waitFor(() => {
      expect(mocks.testProviderInstance).toHaveBeenCalledWith('antigravity');
    });
    expect(
      await screen.findByText('Ready (1.5.24, ACP · 1 model). Google account'),
    ).toBeInTheDocument();
  });
});
