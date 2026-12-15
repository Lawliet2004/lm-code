import { isSubscriptionFormat, remoteModelReady } from './providers';
import type {
  ExternalHarnessConfig,
  HarnessDetectionStatus,
  ModelSelection,
  ProviderConnection,
  ProviderDriverKind,
  ProviderHubConfig,
  ProviderHubSnapshot,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
  ProviderModelInfo,
} from './types';

export function transientAgentError(message?: string | null) {
  return !!message && /timed?\s*out|temporarily unavailable|connection (?:reset|refused|closed)|network (?:unreachable|is unreachable)|broken pipe|unexpected eof/i.test(message);
}

export const EFFORT_LABELS: Record<string, string> = {
  '': 'Default',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
};

export function formatDriverLabel(driver: ProviderDriverKind | string): string {
  switch (driver) {
    case 'codex':
      return 'ChatGPT';
    case 'claude-code':
    case 'claude':
      return 'Claude';
    case 'grok':
      return 'Grok';
    case 'antigravity':
      return 'Antigravity';
    case 'opencode':
      return 'OpenCode';
    case 'locallm':
      return 'LM Code';
    default:
      return driver;
  }
}

export function formatProviderVersion(version: string | null | undefined): string | null {
  const clean = version?.trim();
  if (!clean) return null;
  if (clean.startsWith('v')) return clean;
  if (/^\d+\.\d+/.test(clean)) return `v${clean}`;
  return clean;
}

export function formatCheckedAgo(checkedAtMs: number | null | undefined, nowMs = Date.now()): string {
  if (!checkedAtMs || checkedAtMs <= 0) return 'Not checked yet';
  const elapsedSec = Math.max(0, Math.floor((nowMs - checkedAtMs) / 1000));
  if (elapsedSec < 45) return 'Checked just now';
  const minutes = Math.floor(elapsedSec / 60);
  if (minutes < 60) return `Checked ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Checked ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Checked ${days}d ago`;
}

export function isInstanceEnabledForScope(
  config: ProviderHubConfig,
  instanceId: string,
  projectId: string | null,
): boolean {
  if (projectId) {
    const override = config.projectOverrides?.[projectId]?.[instanceId];
    if (typeof override === 'boolean') return override;
  }
  return config.instances.find(i => i.id === instanceId)?.enabled ?? false;
}

// Show enough of the signed-in identity to distinguish profiles without
// exposing the full address in the composer or in a shared screenshot.
export function maskedEmail(email?: string | null): string {
  const [local, domain] = email?.trim().split('@') ?? [];
  if (!local || !domain) return '';
  return local.slice(0, Math.min(2, local.length - 1)) + '•••' + (local.length > 4 ? local.slice(-1) : '') + '@' + domain;
}

export function accountSubtitle(status: HarnessDetectionStatus) {
  const provider = formatDriverLabel(status.driver ?? status.id);
  const plan = status.authLabel?.split(' · ').find(s => !s.includes('@'));
  const identity = maskedEmail(status.authLabel?.split(' · ').find(s => s.includes('@')));
  return [plan && plan.includes(provider) ? plan : provider, identity || (plan?.includes(provider) ? '' : plan)]
    .filter(Boolean).join(' · ');
}

export function formatInstanceSubtitle(
  _instance: ProviderInstanceConfig,
  status: ProviderInstanceStatus | undefined,
  effectiveEnabled: boolean,
): string {
  if (!effectiveEnabled) return 'Disabled';
  if (!status) return 'Checking…';
  if (!status.installed) return 'Not installed';
  if (transientAgentError(status.error) && !status.connected) return 'Connection interrupted';
  if (status.verification) return 'Verification required';
  if (status.error) return 'Needs attention';
  if (status.auth.status === 'authenticated') {
    const plan = status.auth.planLabel?.trim();
    return maskedEmail(status.auth.email) || plan || 'Connected';
  }
  return 'Sign in required';
}

export function formatInstanceDisplayName(
  instanceId: string | null | undefined,
  statuses?: HarnessDetectionStatus[] | ProviderInstanceStatus[],
): string {
  if (!instanceId || instanceId === 'locallm') return 'LM Code';
  if (statuses) {
    for (const item of statuses) {
      if ('instanceId' in item && item.instanceId === instanceId) {
        return item.displayName || formatDriverLabel(item.driver);
      }
      if ('id' in item && item.id === instanceId) {
        return item.name || formatDriverLabel(item.driver ?? item.id);
      }
    }
  }
  return formatDriverLabel(instanceId);
}

export function resolveModelInfo(
  harnesses: HarnessDetectionStatus[] | undefined,
  activeInstanceId: string,
  activeModelId: string | null | undefined,
): ProviderModelInfo | undefined {
  if (!activeInstanceId || activeInstanceId === 'locallm') return undefined;
  const status = harnesses?.find(h => h.id === activeInstanceId);
  if (!status?.connected || !status.enabled) return undefined;
  return status.models.find(m => !m.hidden && !m.isCustom &&
    (activeModelId ? m.id === activeModelId : m.isDefault));
}

/** Bridge a rich ProviderHubSnapshot into the compact legacy App/Chat state shape. */
export function snapshotToLegacyState(snapshot: ProviderHubSnapshot): {
  config: ExternalHarnessConfig;
  statuses: HarnessDetectionStatus[];
} {
  const connectors: ExternalHarnessConfig['connectors'] = {};
  for (const inst of snapshot.config.instances) {
    connectors[inst.id] = {
      enabled: inst.enabled,
      executable: inst.binaryPath,
      homeDir: inst.homePath,
      model: inst.model,
      reasoningEffort: inst.reasoningEffort,
      approvalMode: inst.approvalMode,
      extraArgs: inst.launchArgs,
      customModels: inst.customModels,
      hiddenModels: inst.hiddenModels,
    };
  }
  const config: ExternalHarnessConfig = {
    defaultHarness: snapshot.config.defaultInstanceId,
    projectOverrides: snapshot.config.projectOverrides,
    connectors,
    favorites: snapshot.config.favorites.map(f => ({
      harness: f.instanceId,
      modelId: f.modelId,
    })),
  };
  const statuses: HarnessDetectionStatus[] = snapshot.statuses.map(st => ({
    id: st.instanceId,
    driver: st.driver,
    name: st.displayName,
    installed: st.installed,
    resolvedPath: st.resolvedPath,
    version: st.version,
    authDetected: st.auth.status === 'authenticated',
    verificationRequired: !!st.verification,
    authLabel:
      st.auth.status === 'authenticated'
        ? [st.auth.planLabel, st.auth.email].filter(Boolean).join(' · ') || st.auth.hint
        : null,
    authHint: st.auth.hint,
    protocol: st.protocol,
    safetyNote: st.safetyNote,
    enabled: st.enabled,
    isDefault: st.isDefault,
    models: st.models,
    supportedModes: st.supportedModes,
    error: st.error,
    connected: st.connected === true,
  }));
  return { config, statuses };
}

export interface DefaultProviderSummary {
  instanceId: string;
  providerLabel: string;
  modelId: string;
  modelLabel: string;
  isBuiltIn: boolean;
}

export interface BuiltInDefaultModelOption {
  value: string;
  label: string;
  selection: ModelSelection;
}

const LOCAL_MODEL_OPTION_KEY = 'locallm::';

/** Encode a built-in (API provider or local) model selection for `<select>` options. */
export function encodeBuiltInModelOption(selection: ModelSelection | null | undefined): string {
  if (!selection?.providerId) return LOCAL_MODEL_OPTION_KEY;
  return `provider::${selection.providerId}::${selection.modelId}`;
}

/** Decode a `<select>` option value back into a built-in `ModelSelection`. */
export function decodeBuiltInModelOption(value: string): ModelSelection {
  if (!value.startsWith('provider::')) return { providerId: null, modelId: '' };
  const rest = value.slice('provider::'.length);
  const sep = rest.indexOf('::');
  if (sep < 0) return { providerId: null, modelId: '' };
  return {
    providerId: rest.slice(0, sep) || null,
    modelId: rest.slice(sep + 2),
  };
}

/** Build the selectable default model options for LM Code's built-in runtime. */
export function listBuiltInDefaultModelOptions(
  providers: ProviderConnection[] | undefined,
  preferredModel: ModelSelection | null | undefined,
  runtimeModelPath?: string | null,
): BuiltInDefaultModelOption[] {
  const localFilename = runtimeModelPath?.split(/[\\/]/).pop()?.trim();
  const options: BuiltInDefaultModelOption[] = [
    {
      value: LOCAL_MODEL_OPTION_KEY,
      label: localFilename ? `Local · ${localFilename}` : 'Local model (llama.cpp)',
      selection: { providerId: null, modelId: '' },
    },
  ];
  for (const provider of providers ?? []) {
    if (!provider.verified || isSubscriptionFormat(provider.apiFormat)) continue;
    for (const model of provider.models) {
      if (!remoteModelReady(provider, model)) continue;
      options.push({
        value: encodeBuiltInModelOption({ providerId: provider.id, modelId: model.id }),
        label: `${provider.name} · ${model.id}`,
        selection: { providerId: provider.id, modelId: model.id },
      });
    }
  }
  if (
    preferredModel?.providerId &&
    !options.some(
      opt =>
        opt.selection.providerId === preferredModel.providerId &&
        opt.selection.modelId === preferredModel.modelId,
    )
  ) {
    const provider = (providers ?? []).find(p => p.id === preferredModel.providerId);
    options.push({
      value: encodeBuiltInModelOption(preferredModel),
      label: `${provider?.name ?? preferredModel.providerId} · ${preferredModel.modelId || 'Choose a model'}`,
      selection: preferredModel,
    });
  }
  return options;
}

/** Summarize the global default provider and model used when starting a new chat. */
export function resolveDefaultProviderSummary({
  config,
  statuses,
  providers,
  preferredModel,
  runtimeModelPath,
}: {
  config: ProviderHubConfig | null | undefined;
  statuses?: ProviderInstanceStatus[] | null;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection | null;
  runtimeModelPath?: string | null;
}): DefaultProviderSummary {
  const instanceId = config?.defaultInstanceId?.trim() || 'locallm';
  if (instanceId === 'locallm') {
    if (preferredModel?.providerId) {
      const provider = (providers ?? []).find(p => p.id === preferredModel.providerId);
      return {
        instanceId: 'locallm',
        providerLabel: provider ? `LM Code · ${provider.name}` : 'LM Code',
        modelId: preferredModel.modelId,
        modelLabel: preferredModel.modelId || 'Choose a model',
        isBuiltIn: true,
      };
    }
    const localFilename = runtimeModelPath?.split(/[\\/]/).pop()?.trim();
    return {
      instanceId: 'locallm',
      providerLabel: 'LM Code',
      modelId: '',
      modelLabel: localFilename || 'Local model (llama.cpp)',
      isBuiltIn: true,
    };
  }

  const instance = config?.instances.find(i => i.id === instanceId);
  const status = (statuses ?? []).find(s => s.instanceId === instanceId);
  const providerLabel =
    instance?.displayName?.trim() ||
    status?.displayName?.trim() ||
    formatDriverLabel(instance?.driver ?? instanceId);
  const models = (status?.models ?? []).filter(m => !m.hidden && !m.isCustom);
  const chosen = instance?.model
    ? models.find(m => m.id === instance.model)
    : models.find(m => m.isDefault) ?? models[0];
  const modelId = instance?.model?.trim() || chosen?.id || '';
  const modelLabel = status?.verification ? 'Verification required' : chosen?.name || instance?.model?.trim() || 'Provider default';
  return {
    instanceId,
    providerLabel,
    modelId,
    modelLabel,
    isBuiltIn: false,
  };
}

/** Produce an updated `ProviderHubConfig` with a new default provider (and optional default model). */
export function buildUpdatedDefaultConfig(
  config: ProviderHubConfig,
  statuses: ProviderInstanceStatus[],
  instanceId: string,
  modelId?: string,
): ProviderHubConfig {
  const targetId = instanceId.trim() || 'locallm';
  if (targetId === 'locallm') {
    return {
      ...config,
      defaultInstanceId: 'locallm',
    };
  }
  const status = statuses.find(s => s.instanceId === targetId);
  return {
    ...config,
    defaultInstanceId: targetId,
    instances: config.instances.map(inst => {
      if (inst.id !== targetId) return inst;
      if (modelId === undefined) {
        return { ...inst, enabled: true };
      }
      const nextModel = modelId.trim();
      const targetModelInfo = status?.models.find(m => m.id === nextModel);
      const keepEffort =
        nextModel === inst.model ||
        (Boolean(inst.reasoningEffort) &&
          Boolean(targetModelInfo?.supportedEfforts.includes(inst.reasoningEffort)));
      return {
        ...inst,
        enabled: true,
        model: nextModel,
        reasoningEffort: keepEffort ? inst.reasoningEffort : '',
      };
    }),
  };
}
