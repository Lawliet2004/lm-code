import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GeneralSettings } from './GeneralSettings';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { ProviderConnection, ProviderHubSnapshot } from '../lib/types';

const sampleHubSnapshot: ProviderHubSnapshot = {
  checkedAt: 1,
  drivers: [],
  config: {
    defaultInstanceId: 'opencode',
    projectOverrides: {},
    favorites: [],
    instances: [
      {
        id: 'opencode',
        driver: 'opencode',
        displayName: 'OpenCode',
        enabled: true,
        binaryPath: 'opencode',
        homePath: '',
        shadowHomePath: '',
        launchArgs: [],
        env: [],
        model: 'opencode/beam-free',
        reasoningEffort: '',
        approvalMode: 'default',
        customModels: [],
        hiddenModels: [],
      },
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
        approvalMode: 'default',
        customModels: [],
        hiddenModels: [],
      },
    ],
  },
  statuses: [
    {
      instanceId: 'opencode',
      driver: 'opencode',
      displayName: 'OpenCode',
      enabled: true,
      isDefault: true,
      installed: true,
      resolvedPath: '/usr/bin/opencode',
      version: '2.2.6',
      protocol: 'CLI JSON',
      safetyNote: '',
      auth: { status: 'authenticated', email: null, planLabel: 'OpenCode', method: 'opencode', hint: '' },
      models: [
        {
          id: 'opencode/beam-free',
          name: 'beam-free (opencode)',
          description: '',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: [],
          defaultEffort: null,
        },
      ],
      supportedModes: ['default'],
      checkedAt: 1,
      error: null,
      connected: true,
    },
    {
      instanceId: 'codex',
      driver: 'codex',
      displayName: 'ChatGPT',
      enabled: true,
      isDefault: false,
      installed: true,
      resolvedPath: '/usr/bin/codex',
      version: '0.174.0',
      protocol: 'App Server',
      safetyNote: '',
      auth: { status: 'authenticated', email: 'me@example.com', planLabel: 'ChatGPT', method: 'oauth', hint: '' },
      models: [
        {
          id: 'gpt-5.4',
          name: 'GPT-5.4',
          description: '',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: [],
          defaultEffort: null,
        },
        {
          id: 'gpt-5.4-mini',
          name: 'GPT-5.4 Mini',
          description: '',
          isDefault: false,
          isCustom: false,
          hidden: false,
          supportedEfforts: [],
          defaultEffort: null,
        },
      ],
      supportedModes: ['default'],
      checkedAt: 1,
      error: null,
      connected: true,
    },
  ],
};

const sampleProviders: ProviderConnection[] = [
  {
    id: 'openai-api',
    name: 'OpenAI',
    apiFormat: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    hasApiKey: true,
    verified: true,
    lastTestedAt: 1,
    models: [
      { id: 'gpt-4o', contextLength: 128000, maxOutputTokens: 16384, toolSupport: 'supported' },
    ],
  },
];

describe('GeneralSettings default provider and model controls', () => {
  it('shows the current default provider and model and switches between OpenCode, ChatGPT, and LM Code', async () => {
    const onSetDefaultProvider = vi.fn(async () => {});
    const hub = {
      snapshot: sampleHubSnapshot,
      setSnapshot: vi.fn(),
      loading: false,
      refresh: vi.fn(async () => {}),
      error: '',
    } satisfies ProviderHub;

    const { rerender } = render(
      <GeneralSettings
        accessMode="ask"
        onAccessMode={vi.fn()}
        busy={false}
        nativeAvailable={true}
        providerHub={hub}
        providers={sampleProviders}
        preferredModel={{ providerId: null, modelId: '' }}
        onSetDefaultProvider={onSetDefaultProvider}
        onPage={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Default provider')).toHaveValue('opencode');
    expect(screen.getByLabelText('Default model')).toHaveValue('opencode/beam-free');
    expect(screen.getByText(/New chats start with/)).toHaveTextContent('OpenCode · beam-free (opencode)');

    await userEvent.selectOptions(screen.getByLabelText('Default provider'), 'codex');
    expect(onSetDefaultProvider).toHaveBeenCalledWith('codex', { applyToDraft: true });

    const codexDefaultSnap: ProviderHubSnapshot = {
      ...sampleHubSnapshot,
      config: { ...sampleHubSnapshot.config, defaultInstanceId: 'codex' },
    };
    rerender(
      <GeneralSettings
        accessMode="ask"
        onAccessMode={vi.fn()}
        busy={false}
        nativeAvailable={true}
        providerHub={{ ...hub, snapshot: codexDefaultSnap }}
        providers={sampleProviders}
        preferredModel={{ providerId: null, modelId: '' }}
        onSetDefaultProvider={onSetDefaultProvider}
        onPage={vi.fn()}
      />,
    );

    await userEvent.selectOptions(screen.getByLabelText('Default model'), 'gpt-5.4-mini');
    expect(onSetDefaultProvider).toHaveBeenCalledWith('codex', {
      modelId: 'gpt-5.4-mini',
      applyToDraft: true,
    });

    await userEvent.selectOptions(screen.getByLabelText('Default provider'), 'locallm');
    expect(onSetDefaultProvider).toHaveBeenCalledWith('locallm', { applyToDraft: true });
  });
});
