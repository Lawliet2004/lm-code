import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HarnessModelPicker } from './HarnessModelPicker';
import type { ExternalHarnessConfig, HarnessDetectionStatus, HarnessSelectionChange } from '../lib/types';

async function chooseAccount(name: RegExp) {
  await userEvent.click(screen.getByRole('button', { name }));
}

const sampleHarnesses: HarnessDetectionStatus[] = [
  {
    id: 'codex',
    driver: 'codex',
    name: 'ChatGPT',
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
  it('changes reasoning for the active model only within its own account', async () => {
    const select = vi.fn(async () => {});
    render(<HarnessModelPicker externalHarnesses={sampleHarnesses} externalHarnessConfig={sampleConfig}
      activeHarness="codex" activeHarnessModel="gpt-6-luna" activeHarnessEffort="medium"
      onSelectHarnessSelection={select} providers={[]} downloadedModels={[]}
      onConfigure={vi.fn()} onClose={vi.fn()} />);
    const thinking = screen.getByRole('listbox', { name: 'Thinking level' });
    expect(within(thinking).getByRole('option', { name: 'Medium' })).toHaveAttribute('aria-selected', 'true');
    expect(within(thinking).getByRole('option', { name: 'Extra' })).toBeInTheDocument();
    await userEvent.click(within(thinking).getByRole('option', { name: 'High' }));
    expect(select).toHaveBeenCalledWith({ harness: 'codex', model: 'gpt-6-luna', reasoningEffort: 'high' });
    await chooseAccount(/^Antigravity Work/);
    expect(screen.queryByRole('listbox', { name: 'Thinking level' })).toBeNull();
  });

  it('shows only the chosen account’s live models and favorites, excluding disabled or signed-out accounts', async () => {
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

    expect(screen.queryByText('Favorites')).not.toBeInTheDocument();
    expect(screen.queryByText('Gemini 4 Hydrogen')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^GPT-6-Luna/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^GPT-5\.6-Luna/ })).toBeInTheDocument();
    expect(screen.queryByText('grok-4.7')).not.toBeInTheDocument();
    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    await chooseAccount(/^Antigravity Work/);
    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getByText('Gemini 4 Hydrogen')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^GPT-6-Luna/ })).not.toBeInTheDocument();
    await chooseAccount(/^Grok/);

    // Star a Grok model
    await userEvent.click(screen.getByRole('button', { name: 'Star grok-4.7' }));
    expect(onToggleFavorite).toHaveBeenCalledWith({ harness: 'grok', modelId: 'grok-4.7' });

    await chooseAccount(/^ChatGPT/);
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

  it('identifies a signed-in Google account that cannot serve prompts', () => {
    const blocked = { ...sampleHarnesses[0], id: 'antigravity-3', name: 'Antigravity 3', connected: false, verificationRequired: true };
    render(<HarnessModelPicker externalHarnesses={[blocked]} externalHarnessConfig={sampleConfig}
      activeHarness={blocked.id} onSelectHarnessSelection={vi.fn()} providers={[]} downloadedModels={[]}
      onConfigure={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Antigravity 3 Verification required/ })).toBeDisabled();
    expect(screen.queryByText('GPT-6-Luna')).toBeNull();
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
    expect(screen.getByText('Connect an account in Settings → Connected agents')).toBeInTheDocument();
    expect(screen.queryByText('GPT-6-Luna')).not.toBeInTheDocument();
    expect(screen.queryByText('grok-4.7')).not.toBeInTheDocument();
    expect(screen.queryByText('Gemini 4 Hydrogen')).not.toBeInTheDocument();
  });

  it('never guesses models from a stale favorite, a custom alias, a hidden entry or a different account', () => {
    const account = sampleHarnesses[0];
    render(<HarnessModelPicker
      externalHarnesses={[{ ...account, models: [
        { ...account.models[0], isCustom: true }, { ...account.models[1], hidden: true },
      ] }, sampleHarnesses[2]]}
      externalHarnessConfig={{ ...sampleConfig, favorites: [{ harness: 'codex', modelId: account.models[0].id }] }}
      activeHarness="codex" onSelectHarnessSelection={vi.fn()} downloadedModels={[]} onConfigure={vi.fn()} onClose={vi.fn()}
    />);
    expect(screen.getByText(/No models available/)).toBeInTheDocument();
    expect(screen.queryByText(/Luna|Hydrogen|CLI default|^Local model$/i)).not.toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: /^GPT-6-Luna/ })).toBeInTheDocument();
  });

  it('switches between two Antigravity catalogs without leaking models between accounts', async () => {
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

    expect(screen.getByText('Gemini 4 Hydrogen')).toBeInTheDocument();
    expect(screen.queryByText('Gemini 4 Neon')).not.toBeInTheDocument();
    await chooseAccount(/^Antigravity 2/);
    expect(screen.queryByText('Gemini 4 Hydrogen')).not.toBeInTheDocument();
    expect(screen.getByText('Gemini 4 Neon')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Gemini 4 Neon/ }));
    expect(onSelectHarnessSelection).toHaveBeenCalledWith({
      harness: 'antigravity-2',
      model: 'gemini-4-neon',
      reasoningEffort: 'high',
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the picker open with thinking levels when selecting a model on another provider, and closes for models without efforts', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    function ControlledPicker() {
      const [selection, setSelection] = useState<HarnessSelectionChange>({
        harness: 'antigravity-work',
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'high',
      });
      return (
        <HarnessModelPicker
          externalHarnesses={sampleHarnesses}
          externalHarnessConfig={sampleConfig}
          activeHarness={selection.harness}
          activeHarnessModel={selection.model}
          activeHarnessEffort={selection.reasoningEffort}
          onSelectHarnessSelection={async next => {
            onSelect(next);
            setSelection(next);
          }}
          providers={[]}
          downloadedModels={[]}
          onConfigure={vi.fn()}
          onClose={onClose}
        />
      );
    }

    render(<ControlledPicker />);

    await chooseAccount(/^ChatGPT/);
    expect(screen.queryByRole('listbox', { name: 'Thinking level' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /^GPT-6-Luna/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      harness: 'codex',
      model: 'gpt-6-luna',
      reasoningEffort: 'medium',
    });
    expect(onClose).not.toHaveBeenCalled();

    const thinking = screen.getByRole('listbox', { name: 'Thinking level' });
    expect(within(thinking).getByRole('option', { name: 'Medium' })).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(within(thinking).getByRole('option', { name: 'Low' }));
    expect(onSelect).toHaveBeenLastCalledWith({
      harness: 'codex',
      model: 'gpt-6-luna',
      reasoningEffort: 'low',
    });
    expect(within(thinking).getByRole('option', { name: 'Low' })).toHaveAttribute('aria-selected', 'true');
    expect(onClose).not.toHaveBeenCalled();

    // Models without thinking levels still close immediately
    await chooseAccount(/^Grok/);
    await userEvent.click(screen.getByRole('button', { name: /^grok-4\.7/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      harness: 'grok',
      model: 'grok-4.7',
      reasoningEffort: '',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('identifies accounts and scopes Astra search and rename to the selected profile', async () => {
  const configure = vi.fn();
  const personal = { ...sampleHarnesses[0], name: 'Personal' };
  const work = { ...personal, name: 'Work', id: 'codex-work', authLabel: 'ChatGPT Pro · work@example.org',
    models: [{ ...personal.models[0], id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] };
  render(<HarnessModelPicker externalHarnesses={[personal, work]} activeHarness="codex"
    downloadedModels={[]} onConfigureHarnesses={configure} onConfigure={vi.fn()} onClose={vi.fn()}
    onSelectHarnessSelection={vi.fn()} />);
  expect(screen.queryByText('GPT-6.3-Astra')).not.toBeInTheDocument();
  await chooseAccount(/^Work/);
  expect(screen.getByText(/wo•••@example.org/)).toBeVisible();
  expect(screen.queryByText(/work@example.org/)).not.toBeInTheDocument();
  await chooseAccount(/^Personal/);
  await userEvent.type(screen.getByLabelText('Search models or providers'), 'GPT 6.3 Astra');
  expect(screen.getByText('GPT-6.3-Astra')).toBeVisible();
  await chooseAccount(/^Work/);
  await userEvent.click(screen.getByRole('button', { name: 'Rename Work' }));
  expect(configure).toHaveBeenCalledWith('codex-work');
});

it('shows the default provider badge and lets the user set any provider or model as default', async () => {
  const onSetDefaultProvider = vi.fn(async () => {});
  const openCodeStatus: HarnessDetectionStatus = {
    id: 'opencode',
    driver: 'opencode',
    name: 'OpenCode',
    installed: true,
    resolvedPath: '/usr/bin/opencode',
    version: '2.2.6',
    authDetected: true,
    connected: true,
    authLabel: 'OpenCode configured',
    authHint: 'OpenCode configured',
    protocol: 'CLI JSON',
    safetyNote: 'Official opencode CLI.',
    enabled: true,
    isDefault: true,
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
    supportedModes: ['default', 'auto'],
    error: null,
  };
  const openCodeDefaultConfig: ExternalHarnessConfig = {
    defaultHarness: 'opencode',
    connectors: {
      opencode: {
        enabled: true,
        executable: '',
        homeDir: '',
        model: 'opencode/beam-free',
        reasoningEffort: '',
        approvalMode: 'default',
        extraArgs: [],
        customModels: [],
        hiddenModels: [],
      },
    },
    favorites: [],
  };

  render(
    <HarnessModelPicker
      externalHarnesses={[openCodeStatus, ...sampleHarnesses]}
      externalHarnessConfig={openCodeDefaultConfig}
      activeHarness="opencode"
      activeHarnessModel="opencode/beam-free"
      preferredModel={{ providerId: null, modelId: '' }}
      onSelectHarnessSelection={vi.fn(async () => {})}
      onSetDefaultProvider={onSetDefaultProvider}
      providers={[
        {
          id: 'openai-api',
          name: 'OpenAI',
          apiFormat: 'openai-responses',
          baseUrl: 'https://api.openai.com/v1',
          hasApiKey: true,
          verified: true,
          lastTestedAt: 1,
          models: [{ id: 'gpt-4o', contextLength: 128000, maxOutputTokens: 16384, toolSupport: 'supported' }],
        },
      ]}
      downloadedModels={[]}
      onConfigure={vi.fn()}
      onClose={vi.fn()}
    />,
  );

  // OpenCode is marked Default in account bar and model row
  expect(screen.getAllByText('Default').length).toBeGreaterThanOrEqual(2);

  // Switch to ChatGPT and set it (and a specific model) as default
  await chooseAccount(/^ChatGPT/);
  await userEvent.click(screen.getByRole('button', { name: 'Set ChatGPT as default' }));
  expect(onSetDefaultProvider).toHaveBeenCalledWith('codex', undefined);

  await userEvent.click(screen.getByRole('button', { name: 'Set GPT-5.6-Luna as default' }));
  expect(onSetDefaultProvider).toHaveBeenCalledWith('codex', { modelId: 'gpt-5.6-luna' });

  // Switch to built-in API providers & local models and set an API model as default
  await chooseAccount(/^OpenAI/);
  await userEvent.click(screen.getByRole('button', { name: 'Set gpt-4o as default' }));
  expect(onSetDefaultProvider).toHaveBeenCalledWith('lmcode', {
    preferredModel: { providerId: 'openai-api', modelId: 'gpt-4o' },
  });
});

it('selects a model from another provider directly from search', async () => {
  const select = vi.fn();
  render(<HarnessModelPicker externalHarnesses={sampleHarnesses} activeHarness="codex"
    downloadedModels={[]} onConfigure={vi.fn()} onClose={vi.fn()} onSelectHarnessSelection={select} />);
  const search = screen.getByRole('searchbox');
  await userEvent.type(search, 'Gemini 4 Hydrogen{Enter}');
  expect(select).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    harness: sampleHarnesses.find(h => h.name === 'Antigravity Work')!.id,
    model: sampleHarnesses.find(h => h.name === 'Antigravity Work')!.models[0].id,
  }));
});

it('supports the Favorites rail tab, multi-account badges (AN/A2/A3), and Ctrl+1..9 quick select', async () => {
  const select = vi.fn(async () => {});
  const onClose = vi.fn();
  const harnesses: HarnessDetectionStatus[] = [
    sampleHarnesses[0],
    sampleHarnesses[1],
    { ...sampleHarnesses[2], id: 'antigravity', name: 'Antigravity' },
    {
      ...sampleHarnesses[2],
      id: 'antigravity-2',
      name: 'Antigravity 2',
      models: [{ ...sampleHarnesses[2].models[0], id: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
    },
    {
      ...sampleHarnesses[2],
      id: 'antigravity-3',
      name: 'Antigravity 3',
      models: [{ ...sampleHarnesses[2].models[0], id: 'gemini-4-helium', name: 'Gemini 4 Helium' }],
    },
  ];
  const { container } = render(
    <HarnessModelPicker
      externalHarnesses={harnesses}
      externalHarnessConfig={{
        defaultHarness: 'antigravity',
        connectors: {},
        favorites: [{ harness: 'antigravity-2', modelId: 'gemini-4-neon' }],
      }}
      activeHarness="codex"
      activeHarnessModel="gpt-6-luna"
      activeHarnessEffort="medium"
      onSelectHarnessSelection={select}
      providers={[]}
      downloadedModels={[]}
      onConfigure={vi.fn()}
      onClose={onClose}
    />,
  );

  // Multi-account Antigravity badges AN / A2 / A3 appear in the rail; single-account ChatGPT / Grok have none
  const rail = screen.getByRole('group', { name: 'Providers' });
  expect(within(rail).getByText('AN')).toBeInTheDocument();
  expect(within(rail).getByText('A2')).toBeInTheDocument();
  expect(within(rail).getByText('A3')).toBeInTheDocument();
  expect(container.querySelectorAll('.mp-rail .ph-icon-badge')).toHaveLength(3);

  // Favorites rail tab shows starred models across accounts
  await userEvent.click(screen.getByRole('button', { name: 'Favorites' }));
  expect(screen.getByRole('button', { name: /^Gemini 4 Neon/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^GPT-6-Luna/ })).not.toBeInTheDocument();

  // Ctrl+1 selects the first visible model directly
  fireEvent.keyDown(document, { key: '1', ctrlKey: true });
  expect(select).toHaveBeenCalledWith({
    harness: 'antigravity-2',
    model: 'gemini-4-neon',
    reasoningEffort: 'high',
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});
