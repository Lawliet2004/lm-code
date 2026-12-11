import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HarnessModelPicker } from './HarnessModelPicker';
import type { ExternalHarnessConfig, HarnessDetectionStatus } from '../lib/types';

const sampleHarnesses: HarnessDetectionStatus[] = [
  {
    id: 'codex',
    driver: 'codex',
    name: 'Codex',
    installed: true,
    resolvedPath: '/home/user/.local/bin/codex',
    version: '0.174.0',
    authDetected: true,
    connected: true,
    authLabel: 'ChatGPT Free · dev@example.com',
    authHint: 'ChatGPT Free',
    protocol: 'App Server',
    safetyNote: 'Official codex CLI.',
    enabled: true,
    isDefault: true,
    models: [
      {
        id: 'gpt-6-luna',
        name: 'GPT-6-Luna',
        description: 'Flagship Codex model.',
        isDefault: true,
        isCustom: false,
        hidden: false,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
      },
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6-Luna',
        description: 'Balanced coding model.',
        isDefault: false,
        isCustom: false,
        hidden: false,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
      },
    ],
    supportedModes: ['default', 'plan', 'auto-edit', 'full-auto'],
    error: null,
  },
  {
    id: 'grok',
    driver: 'grok',
    name: 'Grok',
    installed: true,
    resolvedPath: '/home/user/.local/bin/grok',
    version: '1.0.100',
    authDetected: true,
    connected: true,
    authLabel: 'Grok account',
    authHint: 'Grok account',
    protocol: 'Stream JSON',
    safetyNote: 'Official grok CLI.',
    enabled: true,
    isDefault: false,
    models: [
      {
        id: 'grok-4.7',
        name: 'grok-4.7',
        description: 'Live Grok model.',
        isDefault: true,
        isCustom: false,
        hidden: false,
        supportedEfforts: [],
        defaultEffort: null,
      },
    ],
    supportedModes: ['default'],
    error: null,
  },
  {
    id: 'antigravity-work',
    driver: 'antigravity',
    name: 'Antigravity Work',
    installed: true,
    resolvedPath: '/home/user/.local/bin/agy',
    version: '1.5.24',
    authDetected: true,
    connected: true,
    authLabel: 'Google account',
    authHint: 'Google account',
    protocol: 'ACP',
    safetyNote: 'Official agy CLI.',
    enabled: true,
    isDefault: false,
    models: [
      {
        id: 'gemini-4-hydrogen',
        name: 'Gemini 4 Hydrogen',
        description: 'Default Antigravity agent model.',
        isDefault: true,
        isCustom: false,
        hidden: false,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
    ],
    supportedModes: ['default', 'accept-edits', 'auto', 'plan'],
    error: null,
  },
  {
    id: 'claude-code',
    driver: 'claude-code',
    name: 'Claude',
    installed: true,
    resolvedPath: '/usr/local/bin/claude',
    version: '2.1.0',
    authDetected: false,
    connected: false,
    authLabel: null,
    authHint: 'Authorize in Providers',
    protocol: 'Stream JSON',
    safetyNote: 'Official claude CLI.',
    enabled: true,
    isDefault: false,
    models: [], // No hardcoded models when unauthenticated!
    supportedModes: ['default'],
    error: null,
  },
];

const sampleConfig: ExternalHarnessConfig = {
  defaultHarness: 'codex',
  connectors: {},
  favorites: [{ harness: 'antigravity-work', modelId: 'gemini-4-hydrogen' }],
};

describe('HarnessModelPicker', () => {
  it('dynamically renders multi-instance providers (Codex, Grok, Antigravity Work) and hides unconnected Claude entirely', async () => {
    const onSelectHarnessSelection = vi.fn(async () => {});
    const onToggleFavorite = vi.fn(async () => {});
    const onConfigureHarnesses = vi.fn();
    const onClose = vi.fn();

    render(
      <HarnessModelPicker
        externalHarnesses={sampleHarnesses}
        externalHarnessConfig={sampleConfig}
        activeHarness="codex"
        activeHarnessModel="gpt-6-luna"
        activeHarnessEffort="medium"
        onSelectHarnessSelection={onSelectHarnessSelection}
        onToggleFavorite={onToggleFavorite}
        onConfigureHarnesses={onConfigureHarnesses}
        providers={[]}
        downloadedModels={[]}
        onConfigure={vi.fn()}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getAllByText('Gemini 4 Hydrogen').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Antigravity Work').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('GPT-6-Luna')).toBeInTheDocument();
    expect(screen.getByText('GPT-5.6-Luna')).toBeInTheDocument();
    expect(screen.getByText('grok-4.7')).toBeInTheDocument();
    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    expect(screen.queryByText(/Authorize Claude/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Claude Opus/i)).not.toBeInTheDocument();

    // Star a Grok model
    await userEvent.click(screen.getByRole('button', { name: 'Star grok-4.7' }));
    expect(onToggleFavorite).toHaveBeenCalledWith({ harness: 'grok', modelId: 'grok-4.7' });

    // Search filters down to matching models
    await userEvent.type(screen.getByLabelText('Search models or providers'), '5.6');
    expect(screen.getByText('GPT-5.6-Luna')).toBeInTheDocument();
    expect(screen.queryByText('grok-4.7')).not.toBeInTheDocument();

    // Clicking the model selects instance + exact model + effort
    await userEvent.click(screen.getByRole('button', { name: /^GPT-5\.6-Luna/ }));
    expect(onSelectHarnessSelection).toHaveBeenCalledWith({
      harness: 'codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: 'medium',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows no models for unconnected providers and an empty state when nothing is connected', () => {
    const unconnected = sampleHarnesses.map(h => ({ ...h, connected: false }));
    render(
      <HarnessModelPicker
        externalHarnesses={unconnected}
        externalHarnessConfig={{ ...sampleConfig, favorites: [] }}
        activeHarness="codex"
        onSelectHarnessSelection={vi.fn(async () => {})}
        providers={[]}
        downloadedModels={[]}
        onConfigure={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Connect a provider in Settings → Connections')).toBeInTheDocument();
    expect(screen.queryByText('GPT-6-Luna')).not.toBeInTheDocument();
    expect(screen.queryByText('grok-4.7')).not.toBeInTheDocument();
    expect(screen.queryByText('Gemini 4 Hydrogen')).not.toBeInTheDocument();
  });

  it('shows a zero-results message for unmatched queries and clears search cleanly', async () => {
    render(
      <HarnessModelPicker
        externalHarnesses={sampleHarnesses}
        externalHarnessConfig={sampleConfig}
        activeHarness="codex"
        activeHarnessModel="gpt-6-luna"
        activeHarnessEffort="medium"
        onSelectHarnessSelection={vi.fn(async () => {})}
        providers={[]}
        downloadedModels={[]}
        onConfigure={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const search = screen.getByLabelText('Search models or providers');
    await userEvent.type(search, 'nonexistent-model-xyz');
    expect(screen.getByText('No models matching “nonexistent-model-xyz”')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear model search' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('GPT-6-Luna')).toBeInTheDocument();
  });

  it('lists models from multiple connected Antigravity accounts together and selects the exact account instance', async () => {
    const onSelectHarnessSelection = vi.fn(async () => {});
    const onClose = vi.fn();
    const multiAntigravity: HarnessDetectionStatus[] = [
      {
        id: 'antigravity',
        driver: 'antigravity',
        name: 'Antigravity',
        installed: true,
        resolvedPath: '/home/user/.local/bin/agy',
        version: '1.5.24',
        authDetected: true,
        connected: true,
        authLabel: 'Google AI Pro',
        authHint: 'Google AI Pro',
        protocol: 'ACP',
        safetyNote: 'Official agy CLI.',
        enabled: true,
        isDefault: true,
        models: [
          {
            id: 'gemini-4-hydrogen',
            name: 'Gemini 4 Hydrogen',
            description: 'Account 1 model.',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'high',
          },
        ],
        supportedModes: ['default', 'plan'],
        error: null,
      },
      {
        id: 'antigravity-2',
        driver: 'antigravity',
        name: 'Antigravity 2',
        installed: true,
        resolvedPath: '/home/user/.local/bin/agy',
        version: '1.5.24',
        authDetected: true,
        connected: true,
        authLabel: 'Google AI Ultra',
        authHint: 'Google AI Ultra',
        protocol: 'ACP',
        safetyNote: 'Official agy CLI.',
        enabled: true,
        isDefault: false,
        models: [
          {
            id: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            description: 'Account 2 model.',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
            defaultEffort: 'high',
          },
        ],
        supportedModes: ['default', 'plan'],
        error: null,
      },
    ];

    render(
      <HarnessModelPicker
        externalHarnesses={multiAntigravity}
        externalHarnessConfig={{ defaultHarness: 'antigravity', connectors: {}, favorites: [] }}
        activeHarness="antigravity"
        activeHarnessModel="gemini-4-hydrogen"
        activeHarnessEffort="high"
        onSelectHarnessSelection={onSelectHarnessSelection}
        providers={[]}
        downloadedModels={[]}
        onConfigure={vi.fn()}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('Antigravity')).toBeInTheDocument();
    expect(screen.getByText('Antigravity 2')).toBeInTheDocument();
    expect(screen.getByText('Gemini 4 Hydrogen')).toBeInTheDocument();
    expect(screen.getByText('Gemini 4 Neon')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Gemini 4 Neon/ }));
    expect(onSelectHarnessSelection).toHaveBeenCalledWith({
      harness: 'antigravity-2',
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
