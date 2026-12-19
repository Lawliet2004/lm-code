import { describe, expect, it } from 'vitest';
import {
  buildUpdatedDefaultConfig,
  computeAccountBadges,
  decodeBuiltInModelOption,
  encodeBuiltInModelOption,
  formatCompactModelName,
  listBuiltInDefaultModelOptions,
  resolveApiProviderBrand,
  resolveDefaultProviderSummary,
  transientAgentError,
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
        config: { ...sampleConfig, defaultInstanceId: 'lmcode' },
        statuses: sampleStatuses,
        providers: sampleProviders,
        preferredModel: { providerId: 'openai-api', modelId: 'gpt-4o' },
      }),
    ).toEqual({
      instanceId: 'lmcode',
      providerLabel: 'LM Code · OpenAI',
      modelId: 'gpt-4o',
      modelLabel: 'gpt-4o',
      isBuiltIn: true,
    });

    expect(
      resolveDefaultProviderSummary({
        config: { ...sampleConfig, defaultInstanceId: 'lmcode' },
        statuses: sampleStatuses,
        providers: sampleProviders,
        preferredModel: { providerId: null, modelId: '' },
        runtimeModelPath: '/models/gemma-4.gguf',
      }),
    ).toEqual({
      instanceId: 'lmcode',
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
      'lmcode',
    );
    expect(builtIn.defaultInstanceId).toBe('lmcode');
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

  it('assigns multi-account badges only when a driver has multiple accounts', () => {
    const badges = computeAccountBadges([
      { id: 'codex', driver: 'codex', name: 'ChatGPT' },
      { id: 'grok', driver: 'grok', name: 'Grok' },
      { id: 'antigravity', driver: 'antigravity', name: 'Antigravity' },
      { id: 'antigravity-2', driver: 'antigravity', name: 'Antigravity 2' },
      { id: 'antigravity-3', driver: 'antigravity', name: 'Antigravity 3' },
    ]);
    expect(badges.get('codex')).toBeUndefined();
    expect(badges.get('grok')).toBeUndefined();
    expect(badges.get('antigravity')).toBe('AN');
    expect(badges.get('antigravity-2')).toBe('A2');
    expect(badges.get('antigravity-3')).toBe('A3');

    const namedCodex = computeAccountBadges([
      { id: 'codex-1', driver: 'codex', name: 'Personal' },
      { id: 'codex-2', driver: 'codex', name: 'Work' },
    ]);
    expect(namedCodex.get('codex-1')).toBe('PE');
    expect(namedCodex.get('codex-2')).toBe('WO');
  });

  it('resolves API provider brand logos and compact model names', () => {
    expect(resolveApiProviderBrand({ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiFormat: 'openai-responses' })).toBe('openai');
    expect(resolveApiProviderBrand({ name: 'Anthropic', baseUrl: 'https://api.anthropic.com', apiFormat: 'claude-messages' })).toBe('claude');
    expect(resolveApiProviderBrand({ name: 'Google AI', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiFormat: 'openai-chat-completions' })).toBe('gemini');
    expect(resolveApiProviderBrand({ name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiFormat: 'openai-chat-completions' })).toBe('openrouter');
    expect(resolveApiProviderBrand({ name: 'Ollama', baseUrl: 'http://localhost:11434/v1', apiFormat: 'openai-chat-completions' })).toBe('ollama');
    expect(resolveApiProviderBrand({ name: 'Custom Host', baseUrl: 'https://llm.internal/v1', apiFormat: 'openai-chat-completions' })).toBe('api');

    expect(formatCompactModelName('Gemini 4 Hydrogen')).toBe('4 Hydrogen');
    expect(formatCompactModelName('GPT-6-Luna')).toBe('GPT-6-Luna');
  });

  it('treats Antigravity/ACP network, DNS, and disconnect failures as transient rather than sign-out', () => {
    expect(transientAgentError('Antigravity could not refresh your Google session over the network.')).toBe(true);
    expect(transientAgentError('Agent disconnected before completing the request.')).toBe(true);
    expect(transientAgentError('Post "https://oauth2.googleapis.com/token": dial tcp: server misbehaving')).toBe(true);
    expect(transientAgentError('token refresh failed: context canceled')).toBe(true);
    expect(transientAgentError('Antigravity credential storage is temporarily unavailable or busy.')).toBe(true);
    expect(transientAgentError('Antigravity is busy with an active session and temporarily unavailable for checks.')).toBe(true);
    expect(transientAgentError('org.freedesktop.secrets: keyring is locked')).toBe(true);
    expect(transientAgentError('HTTP 503 service unavailable')).toBe(true);
    expect(transientAgentError('Authentication required')).toBe(false);
    expect(transientAgentError('VALIDATION_REQUIRED')).toBe(false);
  });
});
