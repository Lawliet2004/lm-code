import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DriverDescriptor,
  Project,
  ProviderAuthFlowState,
  ProviderHubSnapshot,
} from '../../lib/types';
import { ProviderSettingsPanel } from './ProviderSettingsPanel';

const mocks = vi.hoisted(() => ({
  getProviderHubSnapshot: vi.fn(),
  saveProviderHubConfig: vi.fn(),
  createProviderInstance: vi.fn(),
  upsertProviderInstance: vi.fn(),
  removeProviderInstance: vi.fn(),
  setProjectProviderOverride: vi.fn(),
  probeProviderInstance: vi.fn(),
  testProviderInstance: vi.fn(),
  startProviderAuth: vi.fn(),
  openProviderAuthTerminal: vi.fn(),
  submitProviderAuthInput: vi.fn(),
  cancelProviderAuth: vi.fn(),
  logoutProviderInstance: vi.fn(),
  onProviderAuth: vi.fn(),
  authListener: null as ((flow: ProviderAuthFlowState) => void) | null,
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(async () => {}),
}));

vi.mock('../../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    getProviderHubSnapshot: mocks.getProviderHubSnapshot,
    saveProviderHubConfig: mocks.saveProviderHubConfig,
    createProviderInstance: mocks.createProviderInstance,
    upsertProviderInstance: mocks.upsertProviderInstance,
    removeProviderInstance: mocks.removeProviderInstance,
    setProjectProviderOverride: mocks.setProjectProviderOverride,
    probeProviderInstance: mocks.probeProviderInstance,
    testProviderInstance: mocks.testProviderInstance,
    startProviderAuth: mocks.startProviderAuth,
    openProviderAuthTerminal: mocks.openProviderAuthTerminal,
    submitProviderAuthInput: mocks.submitProviderAuthInput,
    cancelProviderAuth: mocks.cancelProviderAuth,
    logoutProviderInstance: mocks.logoutProviderInstance,
    onProviderAuth: mocks.onProviderAuth,
  },
}));

const sampleDrivers: DriverDescriptor[] = [
  {
    kind: 'codex',
    displayName: 'Codex',
    shortDescription: 'OpenAI Codex CLI (ChatGPT subscription or API).',
    protocolLabel: 'App Server',
    defaultBinary: 'codex',
    defaultHomeDir: '~/.codex',
    supportsMultipleInstances: true,
    supportsShadowHome: true,
    supportsInAppAuth: true,
    featured: true,
    safetyNote: 'Uses official `codex app-server`.',
    runtimeFields: [
      {
        key: 'binaryPath',
        label: 'Binary path',
        description: 'Path to the Codex binary used by this instance.',
        placeholder: 'codex',
        control: 'path',
        options: [],
      },
      {
        key: 'homePath',
        label: 'CODEX_HOME path',
        description: 'Custom Codex home and config directory.',
        placeholder: '~/.codex',
        control: 'path',
        options: [],
      },
      {
        key: 'shadowHomePath',
        label: 'Shadow home path',
        description: 'Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.',
        placeholder: '~/.codex-t3/personal',
        control: 'path',
        options: [],
      },
      {
        key: 'launchArgs',
        label: 'Launch arguments',
        description: 'Additional CLI arguments passed to codex app-server on session start.',
        placeholder: '--profile dev',
        control: 'args',
        options: [],
      },
    ],
    envFields: [
      {
        name: 'OPENAI_API_KEY',
        label: 'OPENAI_API_KEY',
        description: 'Optional API key when not using ChatGPT OAuth.',
        placeholder: 'sk-...',
        sensitive: true,
      },
    ],
  },
  {
    kind: 'claude-code',
    displayName: 'Claude',
    shortDescription: 'Official Anthropic Claude Code CLI.',
    protocolLabel: 'Stream JSON',
    defaultBinary: 'claude',
    defaultHomeDir: '~/.claude',
    supportsMultipleInstances: true,
    supportsShadowHome: false,
    supportsInAppAuth: true,
    featured: true,
    safetyNote: 'Uses official `claude` CLI.',
    runtimeFields: [
      {
        key: 'binaryPath',
        label: 'Binary path',
        description: 'Path to the Claude CLI binary.',
        placeholder: 'claude',
        control: 'path',
        options: [],
      },
      {
        key: 'homePath',
        label: 'CLAUDE_CONFIG_DIR path',
        description: 'Custom Claude Code profile directory.',
        placeholder: '~/.claude',
        control: 'path',
        options: [],
      },
    ],
    envFields: [],
  },
  {
    kind: 'grok',
    displayName: 'Grok',
    shortDescription: 'Official xAI Grok CLI.',
    protocolLabel: 'Stream JSON',
    defaultBinary: 'grok',
    defaultHomeDir: '~/.grok',
    supportsMultipleInstances: true,
    supportsShadowHome: false,
    supportsInAppAuth: true,
    featured: true,
    safetyNote: 'Uses official `grok` CLI.',
    runtimeFields: [
      {
        key: 'binaryPath',
        label: 'Binary path',
        description: 'Path to the Grok binary.',
        placeholder: 'grok',
        control: 'path',
        options: [],
      },
    ],
    envFields: [],
  },
  {
    kind: 'antigravity',
    displayName: 'Antigravity',
    shortDescription: 'Official Antigravity CLI over ACP.',
    protocolLabel: 'ACP',
    defaultBinary: 'agy',
    defaultHomeDir: '~/.gemini',
    supportsMultipleInstances: true,
    supportsShadowHome: false,
    supportsInAppAuth: true,
    featured: true,
    safetyNote: 'Uses official `agy acp --stdio`.',
    runtimeFields: [
      {
        key: 'binaryPath',
        label: 'Binary path',
        description: 'Path to the agy binary.',
        placeholder: 'agy',
        control: 'path',
        options: [],
      },
    ],
    envFields: [],
  },
];

function makeInitialSnapshot(): ProviderHubSnapshot {
  return {
    checkedAt: Date.now() - 120_000,
    drivers: sampleDrivers,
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
          binaryPath: 'codex',
          homePath: '~/.codex',
          shadowHomePath: '~/.codex-t3/personal',
          launchArgs: [],
          env: [],
          model: 'gpt-6-luna',
          reasoningEffort: 'high',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'claude-code',
          driver: 'claude-code',
          displayName: 'Claude',
          enabled: true,
          binaryPath: 'claude',
          homePath: '~/.claude',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: '',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'grok',
          driver: 'grok',
          displayName: 'Grok',
          enabled: true,
          binaryPath: 'grok',
          homePath: '',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'grok-4.7',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'antigravity',
          driver: 'antigravity',
          displayName: 'Antigravity',
          enabled: true,
          binaryPath: 'agy',
          homePath: '~/.gemini',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'gemini-4-hydrogen',
          reasoningEffort: '',
          approvalMode: 'default',
          customModels: [],
          hiddenModels: [],
        },
        {
          id: 'antigravity-work',
          driver: 'antigravity',
          displayName: 'Antigravity Work',
          enabled: true,
          binaryPath: 'agy',
          homePath: '~/.gemini-work',
          shadowHomePath: '',
          launchArgs: [],
          env: [],
          model: 'gemini-4-hydrogen',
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
        safetyNote: 'Uses official `codex app-server`.',
        auth: {
          status: 'authenticated',
          email: 'dev@example.com',
          planLabel: 'ChatGPT Free Subscription',
          method: 'oauth',
          hint: 'ChatGPT Free Subscription',
        },
        models: [
          {
            id: 'gpt-6-luna',
            name: 'GPT-6-Luna',
            description: 'Live Codex model.',
            isDefault: true,
            isCustom: false,
            hidden: false,
            supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
            defaultEffort: 'medium',
          },
        ],
        supportedModes: ['default', 'plan', 'auto-edit', 'full-auto'],
        checkedAt: Date.now(),
        error: null,
      },
      {
        instanceId: 'claude-code',
        driver: 'claude-code',
        displayName: 'Claude',
        enabled: true,
        isDefault: false,
        installed: true,
        resolvedPath: '/usr/local/bin/claude',
        version: '2.1.0',
        protocol: 'Stream JSON',
        safetyNote: 'Uses official `claude` CLI.',
        auth: {
          status: 'unauthenticated',
          email: null,
          planLabel: null,
          method: null,
          hint: 'Not signed in to Claude Code.',
        },
        models: [], // Zero hardcoded Claude models!
        supportedModes: ['default', 'plan'],
        checkedAt: Date.now(),
        error: null,
      },
      {
        instanceId: 'grok',
        driver: 'grok',
        displayName: 'Grok',
        enabled: true,
        isDefault: false,
        installed: true,
        resolvedPath: '/home/user/.local/bin/grok',
        version: '1.0.100',
        protocol: 'Stream JSON',
        safetyNote: 'Uses official `grok` CLI.',
        auth: {
          status: 'authenticated',
          email: null,
          planLabel: 'Grok account',
          method: 'oauth',
          hint: 'Grok account',
        },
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
        safetyNote: 'Uses official `agy acp --stdio`.',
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
            description: 'Live Antigravity model.',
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
      {
        instanceId: 'antigravity-work',
        driver: 'antigravity',
        displayName: 'Antigravity Work',
        enabled: true,
        isDefault: false,
        installed: true,
        resolvedPath: '/home/user/.local/bin/agy',
        version: '1.5.24',
        protocol: 'ACP',
        safetyNote: 'Uses official `agy acp --stdio`.',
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
            description: 'Live Antigravity model.',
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
}

const sampleProjects: Project[] = [
  { id: 'proj-1', name: 'localLM', path: '/workspace/localLM' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authListener = null;
  const initial = makeInitialSnapshot();
  mocks.getProviderHubSnapshot.mockResolvedValue(initial);
  mocks.onProviderAuth.mockImplementation(async (cb: (flow: ProviderAuthFlowState) => void) => {
    mocks.authListener = cb;
    return () => {
      mocks.authListener = null;
    };
  });
  mocks.saveProviderHubConfig.mockImplementation(async cfg => cfg);
  mocks.upsertProviderInstance.mockImplementation(async inst => {
    const snap = makeInitialSnapshot();
    snap.config.instances = snap.config.instances.map(i => (i.id === inst.id ? inst : i));
    return snap;
  });
  mocks.setProjectProviderOverride.mockImplementation(async (projectId, instanceId, enabled) => {
    const snap = makeInitialSnapshot();
    snap.config.projectOverrides = { [projectId]: { [instanceId]: enabled } };
    return snap.config;
  });
  mocks.testProviderInstance.mockResolvedValue({
    instanceId: 'codex',
    driver: 'codex',
    ok: true,
    resolvedPath: '/home/user/.local/bin/codex',
    version: '0.174.0',
    message: 'Ready (v0.174.0, App Server · 1 live model).',
  });
});

describe('ProviderSettingsPanel', () => {
  it('renders T3 Code master-detail layout with Codex, Claude (zero hardcoded models), Grok, and multiple Antigravity instances', async () => {
    render(<ProviderSettingsPanel projects={sampleProjects} />);

    expect(await screen.findByRole('heading', { name: 'Connections' })).toBeInTheDocument();
    expect(screen.getAllByText('v0.174.0').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('v1.0.100')).toBeInTheDocument();
    expect(screen.getByText('Antigravity Work')).toBeInTheDocument();

    // Schema-driven runtime fields for Codex match T3 Code layout
    expect(screen.getByLabelText('Binary path')).toHaveValue('codex');
    expect(screen.getByLabelText('CODEX_HOME path')).toHaveValue('~/.codex');
    expect(screen.getByLabelText('Shadow home path')).toHaveValue('~/.codex-t3/personal');
    expect(screen.getByLabelText('Launch arguments')).toBeInTheDocument();

    // Email is redacted by default and reveals on click
    const emailBtn = screen.getByRole('button', { name: 'Reveal account email' });
    expect(emailBtn).toHaveClass('blurred');
    await userEvent.click(emailBtn);
    expect(screen.getByRole('button', { name: 'Hide account email' })).not.toHaveClass('blurred');

    // Switch to unauthenticated Claude instance: must show 0 models & Authorize button, never hardcoded Claude models
    await userEvent.click(screen.getByRole('button', { name: /Claude/ }));
    expect(
      screen.getByText('Authorize this provider above to discover its live available models.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/claude-opus/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/claude-sonnet/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authorize' })).toBeInTheDocument();
  });

  it('runs in-app Authorize flow, displays OAuth link and device code, and auto-discovers live models on completion', async () => {
    mocks.startProviderAuth.mockResolvedValue({
      instanceId: 'claude-code',
      flowId: 'flow-1',
      phase: 'waiting',
      authUrl: 'https://claude.ai/oauth/authorize?code=xyz',
      deviceCode: 'ABCD-1234',
      command: 'claude auth login',
      message: 'Complete sign-in in your browser.',
      outputLines: ['Open https://claude.ai/oauth/authorize?code=xyz and enter ABCD-1234'],
      updatedAt: Date.now(),
    });
    mocks.probeProviderInstance.mockResolvedValue({
      ...makeInitialSnapshot().statuses[1],
      auth: {
        status: 'authenticated',
        email: 'user@anthropic.test',
        planLabel: 'Claude Pro',
        method: 'oauth',
        hint: 'Claude Pro',
      },
      models: [
        {
          id: 'claude-live-discovered',
          name: 'Claude Live Discovered',
          description: 'Returned by live control_request initialize.',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: ['low', 'medium', 'high'],
          defaultEffort: 'medium',
        },
      ],
    });

    render(<ProviderSettingsPanel />);
    await screen.findByRole('heading', { name: 'Connections' });

    await userEvent.click(screen.getByRole('button', { name: /Claude/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Authorize' }));

    expect(mocks.startProviderAuth).toHaveBeenCalledWith('claude-code');
    expect(await screen.findByRole('button', { name: 'Open browser' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument();
    expect(screen.getByText('Code: ABCD-1234')).toBeInTheDocument();

    // Simulate backend auth completion event -> should probe live models automatically
    await act(async () => {
      mocks.authListener?.({
        instanceId: 'claude-code',
        flowId: 'flow-1',
        phase: 'succeeded',
        authUrl: null,
        deviceCode: null,
        command: 'claude auth login',
        message: 'Claude authorized.',
        outputLines: [],
        updatedAt: Date.now(),
      });
    });

    await waitFor(() => {
      expect(mocks.probeProviderInstance).toHaveBeenCalledWith('claude-code');
    });
    expect(await screen.findByText('Claude Live Discovered')).toBeInTheDocument();
  });

  it('adds a second Codex instance with a shadow home via AddProviderModal and supports per-project overrides', async () => {
    const createdSnap = makeInitialSnapshot();
    createdSnap.config.instances.push({
      id: 'codex-2',
      driver: 'codex',
      displayName: 'Codex Work',
      enabled: true,
      binaryPath: 'codex',
      homePath: '~/.codex',
      shadowHomePath: '~/.codex-t3/work',
      launchArgs: [],
      env: [],
      model: '',
      reasoningEffort: '',
      approvalMode: 'default',
      customModels: [],
      hiddenModels: [],
    });
    mocks.createProviderInstance.mockResolvedValue(createdSnap);

    render(<ProviderSettingsPanel projects={sampleProjects} />);
    await screen.findByRole('heading', { name: 'Connections' });

    // Add a new multi-instance Codex profile
    await userEvent.click(screen.getAllByRole('button', { name: 'Add account' })[0]);
    expect(screen.getByRole('dialog', { name: 'Add account' })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('New provider display name'), 'Codex Work');
    await userEvent.type(screen.getByLabelText('New provider shadow home path'), '~/.codex-t3/work');
    await userEvent.click(
      screen
        .getAllByRole('button', { name: 'Add account' })
        .find(btn => btn.getAttribute('type') === 'submit')!,
    );

    await waitFor(() => {
      expect(mocks.createProviderInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          driver: 'codex',
          displayName: 'Codex Work',
          shadowHomePath: '~/.codex-t3/work',
        }),
      );
    });
    expect(await screen.findByRole('heading', { name: 'Codex Work' })).toBeInTheDocument();

    // Scope selector switches to project override and toggles Grok for that project
    await userEvent.selectOptions(screen.getByLabelText('Settings project scope'), 'proj-1');
    await userEvent.click(screen.getByLabelText('Enable Grok'));

    await waitFor(() => {
      expect(mocks.setProjectProviderOverride).toHaveBeenCalledWith('proj-1', 'grok', false);
    });
  });

  it('saves Display name changes and runs CLI connection test', async () => {
    const user = userEvent.setup();
    render(<ProviderSettingsPanel />);

    const nameInput = await screen.findByLabelText('Display name');
    expect(nameInput).toHaveValue('Codex');
    await user.clear(nameInput);
    expect(nameInput).toHaveValue('');
    await user.type(nameInput, 'Codex Personal');
    await user.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);

    await waitFor(() => {
      expect(mocks.upsertProviderInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'codex',
          displayName: 'Codex Personal',
        }),
      );
    });

    await userEvent.click(screen.getByRole('button', { name: 'Test CLI' }));
    expect(mocks.testProviderInstance).toHaveBeenCalledWith('codex');
    expect(
      await screen.findByText('Ready (v0.174.0, App Server · 1 live model).'),
    ).toBeInTheDocument();
  });

  it('supports copy-link and paste-authorization-code OAuth flow for a second Antigravity account', async () => {
    const snap = makeInitialSnapshot();
    const secondStatus = snap.statuses.find(s => s.instanceId === 'antigravity-work')!;
    secondStatus.auth = {
      status: 'unauthenticated',
      email: null,
      planLabel: null,
      method: null,
      hint: 'Sign in with Google required.',
    };
    secondStatus.models = [];
    secondStatus.connected = false;
    mocks.getProviderHubSnapshot.mockResolvedValue(snap);

    mocks.startProviderAuth.mockResolvedValue({
      instanceId: 'antigravity-work',
      flowId: 'agy-flow-1',
      phase: 'waiting',
      authUrl: 'https://accounts.google.com/o/oauth2/auth?client_id=agy&state=abc',
      deviceCode: null,
      awaitingInput: true,
      inputPrompt: 'Paste the authorization code or callback URL from your browser',
      command: 'agy acp --gemini-dir ~/.gemini-work --login',
      message: 'Copy or open the link, sign in with your Google account, then paste the authorization code below.',
      outputLines: [],
      updatedAt: Date.now(),
    });
    mocks.submitProviderAuthInput.mockResolvedValue({
      instanceId: 'antigravity-work',
      flowId: 'agy-flow-1',
      phase: 'verifying',
      authUrl: 'https://accounts.google.com/o/oauth2/auth?client_id=agy&state=abc',
      deviceCode: null,
      awaitingInput: false,
      inputPrompt: null,
      command: 'agy acp --gemini-dir ~/.gemini-work --login',
      message: 'Verifying authorization code…',
      outputLines: [],
      updatedAt: Date.now(),
    });
    mocks.probeProviderInstance.mockResolvedValue({
      ...secondStatus,
      connected: true,
      auth: {
        status: 'authenticated',
        email: 'second@example.com',
        planLabel: 'Google AI Pro',
        method: 'google',
        hint: 'Google AI Pro',
      },
      models: [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          description: 'Second Google account model.',
          isDefault: true,
          isCustom: false,
          hidden: false,
          supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'high',
        },
      ],
    });

    const user = userEvent.setup();
    render(<ProviderSettingsPanel />);
    await screen.findByRole('heading', { name: 'Connections' });

    await user.click(screen.getByRole('button', { name: /Antigravity Work/ }));
    await user.click(screen.getByRole('button', { name: 'Authorize' }));

    expect(mocks.startProviderAuth).toHaveBeenCalledWith('antigravity-work');
    expect(await screen.findByRole('button', { name: 'Copy sign-in link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open browser' })).toBeInTheDocument();

    const codeInput = screen.getByLabelText('Authorization code or callback URL');
    await user.type(codeInput, '4/0A-sample-auth-code');
    await user.click(screen.getByRole('button', { name: 'Complete sign-in' }));

    expect(mocks.submitProviderAuthInput).toHaveBeenCalledWith(
      'antigravity-work',
      '4/0A-sample-auth-code',
    );

    await act(async () => {
      mocks.authListener?.({
        instanceId: 'antigravity-work',
        flowId: 'agy-flow-1',
        phase: 'succeeded',
        authUrl: null,
        deviceCode: null,
        awaitingInput: false,
        inputPrompt: null,
        command: 'agy acp --gemini-dir ~/.gemini-work --login',
        message: 'Signed in successfully.',
        outputLines: [],
        updatedAt: Date.now(),
      });
    });

    await waitFor(() => {
      expect(mocks.probeProviderInstance).toHaveBeenCalledWith('antigravity-work');
    });
    expect(await screen.findByText('Gemini 4 Neon')).toBeInTheDocument();
  });

  it('adapts ProviderRuntimeForm approval options per driver (Antigravity 4 modes vs Grok 6 modes)', async () => {
    const snap = makeInitialSnapshot();
    snap.statuses.find(s => s.instanceId === 'antigravity')!.supportedModes = [
      'default',
      'accept-edits',
      'auto',
      'plan',
    ];
    snap.statuses.find(s => s.instanceId === 'grok')!.supportedModes = [
      'default',
      'plan',
      'acceptEdits',
      'auto',
      'dontAsk',
      'bypassPermissions',
    ];
    mocks.getProviderHubSnapshot.mockResolvedValue(snap);

    render(<ProviderSettingsPanel />);
    await screen.findByRole('heading', { name: 'Connections' });

    await userEvent.click(screen.getAllByRole('button', { name: /^Antigravity/ })[0]);
    const agySelect = await screen.findByLabelText('Antigravity approval mode');
    expect(agySelect.querySelectorAll('option')).toHaveLength(4);
    expect(agySelect.querySelector('option[value="accept-edits"]')).not.toBeNull();
    expect(agySelect.querySelector('option[value="auto"]')).not.toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /^Grok/ }));
    const grokSelect = await screen.findByLabelText('Grok approval mode');
    expect(grokSelect.querySelectorAll('option')).toHaveLength(6);
    expect(grokSelect.querySelector('option[value="dontAsk"]')).not.toBeNull();
    expect(grokSelect.querySelector('option[value="bypassPermissions"]')).not.toBeNull();
  });
});
