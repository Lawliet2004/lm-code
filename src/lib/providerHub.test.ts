import { describe, expect, it } from 'vitest';
import {
  buildUpdatedDefaultConfig,
  decodeBuiltInModelOption,
  encodeBuiltInModelOption,
  listBuiltInDefaultModelOptions,
  resolveDefaultProviderSummary,
} from './providerHub';
import type {
  ProviderConnection,
  ProviderHubConfig,
  ProviderInstanceStatus,
} from './types';

const sampleConfig: ProviderHubConfig = {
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
      model: 'google/gemini-3.8-flash',
      reasoningEffort: '',
      approvalMode: 'default',
      customModels: [],
      hiddenModels: [],
    },
    {
      id: 'codex',
      driver: 'codex',
      displayName: 'ChatGPT',
      enabled: false,
      binaryPath: 'codex',
      homePath: '',
      shadowHomePath: '',
      launchArgs: [],
      env: [],
      model: '',
      reasoningEffort: 'high',
      approvalMode: 'default',
      customModels: [],
      hiddenModels: [],
    },
  ],
};

const sampleStatuses: ProviderInstanceStatus[] = [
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
    auth: {
      status: 'authenticated',
      email: null,
      planLabel: 'OpenCode configured',
      method: 'opencode',
      hint: '',
    },
    models: [
      {
        id: 'google/gemini-3.8-flash',
        name: 'gemini-3.8-flash (google)',
        description: '',
        isDefault: true,
        isCustom: false,
        hidden: false,
        supportedEfforts: [],
        defaultEffort: null,
      },
    ],
    supportedModes: ['default', 'auto'],
    checkedAt: 1,
    error: null,
    connected: true,
  },
  {
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'ChatGPT',
    enabled: false,
    isDefault: false,
    installed: true,
    resolvedPath: '/usr/bin/codex',
    version: '0.174.0',
    protocol: 'App Server',
    safetyNote: '',
    auth: {
      status: 'authenticated',
      email: 'user@example.com',
      planLabel: 'ChatGPT Plus',
      method: 'oauth',
      hint: '',
    },
    models: [
      {
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        description: '',
        isDefault: true,
        isCustom: false,
        hidden: false,
        supportedEfforts: ['medium', 'high'],
        defaultEffort: 'medium',
      },
      {
        id: 'gpt-5.4-mini',
        name: 'GPT-5.4 Mini',
        description: '',
        isDefault: false,
        isCustom: false,
        hidden: false,
        supportedEfforts: ['low', 'medium'],
        defaultEffort: 'medium',
      },
    ],
    supportedModes: ['default'],
    checkedAt: 1,
    error: null,
    connected: true,
  },
];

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
      {
        id: 'gpt-4o',
        contextLength: 128000,
        maxOutputTokens: 16384,
        toolSupport: 'supported',
      },
    ],
  },
];

describe('providerHub default provider helpers', () => {
  it('summarizes external and built-in default providers and models', () => {
    expect(
      resolveDefaultProviderSummary({
        config: sampleConfig,
        statuses: sampleStatuses,
        providers: sampleProviders,
        preferredModel: { providerId: null, modelId: '' },
      }),
    ).toEqual({
      instanceId: 'opencode',
      providerLabel: 'OpenCode',
      modelId: 'google/gemini-3.8-flash',
      modelLabel: 'gemini-3.8-flash (google)',
      isBuiltIn: false,
    });

    expect(
      resolveDefaultProviderSummary({
        config: { ...sampleConfig, defaultInstanceId: 'locallm' },
        statuses: sampleStatuses,
        providers: sampleProviders,
        preferredModel: { providerId: 'openai-api', modelId: 'gpt-4o' },
      }),
    ).toEqual({
      instanceId: 'locallm',
      providerLabel: 'LM Code · OpenAI',
      modelId: 'gpt-4o',
      modelLabel: 'gpt-4o',
      isBuiltIn: true,
    });

    expect(
      resolveDefaultProviderSummary({
        config: { ...sampleConfig, defaultInstanceId: 'locallm' },
        statuses: sampleStatuses,
        providers: sampleProviders,
        preferredModel: { providerId: null, modelId: '' },
        runtimeModelPath: '/models/gemma-4.gguf',
      }),
    ).toEqual({
      instanceId: 'locallm',
      providerLabel: 'LM Code',
      modelId: '',
      modelLabel: 'gemma-4.gguf',
      isBuiltIn: true,
    });
  });

  it('switches default provider from OpenCode to ChatGPT, enables it, and updates model/effort safely', () => {
    const withCompatibleModel = buildUpdatedDefaultConfig(
      sampleConfig,
      sampleStatuses,
      'codex',
      'gpt-5.4',
    );
    expect(withCompatibleModel.defaultInstanceId).toBe('codex');
    const codex = withCompatibleModel.instances.find(i => i.id === 'codex')!;
    expect(codex.enabled).toBe(true);
    expect(codex.model).toBe('gpt-5.4');
    expect(codex.reasoningEffort).toBe('high');

    const withIncompatibleEffortModel = buildUpdatedDefaultConfig(
      sampleConfig,
      sampleStatuses,
      'codex',
      'gpt-5.4-mini',
    );
    expect(
      withIncompatibleEffortModel.instances.find(i => i.id === 'codex')!.reasoningEffort,
    ).toBe('');

    const builtIn = buildUpdatedDefaultConfig(
      sampleConfig,
      sampleStatuses,
      'locallm',
    );
    expect(builtIn.defaultInstanceId).toBe('locallm');
  });

  it('encodes, decodes, and lists built-in default model options', () => {
    const options = listBuiltInDefaultModelOptions(
      sampleProviders,
      { providerId: 'openai-api', modelId: 'gpt-4o' },
      '/models/qwen.gguf',
    );
    expect(options.map(o => o.label)).toEqual([
      'Local · qwen.gguf',
      'OpenAI · gpt-4o',
    ]);
    const encoded = encodeBuiltInModelOption({ providerId: 'openai-api', modelId: 'gpt-4o' });
    expect(decodeBuiltInModelOption(encoded)).toEqual({
      providerId: 'openai-api',
      modelId: 'gpt-4o',
    });
    expect(decodeBuiltInModelOption(encodeBuiltInModelOption(null))).toEqual({
      providerId: null,
      modelId: '',
    });
  });
});
