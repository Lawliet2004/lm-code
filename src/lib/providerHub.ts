import type {
  ExternalHarnessConfig,
  HarnessDetectionStatus,
  ProviderDriverKind,
  ProviderHubConfig,
  ProviderHubSnapshot,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
  ProviderModelInfo,
} from './types';

export const EFFORT_LABELS: Record<string, string> = {
  '': 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
};

export function formatDriverLabel(driver: ProviderDriverKind | string): string {
  switch (driver) {
    case 'codex':
      return 'Codex';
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
      return 'LocalLM';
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

export function formatInstanceSubtitle(
  _instance: ProviderInstanceConfig,
  status: ProviderInstanceStatus | undefined,
  effectiveEnabled: boolean,
): string {
  if (!effectiveEnabled) return 'Disabled';
  if (!status) return 'Checking…';
  if (!status.installed) return 'Not installed';
  if (status.error) return 'Needs attention';
  if (status.auth.status === 'authenticated') {
    const plan = status.auth.planLabel?.trim();
    return plan ? `Authenticated · ${plan}` : 'Authenticated';
  }
  return 'Sign in required';
}

export function formatInstanceDisplayName(
  instanceId: string | null | undefined,
  statuses?: HarnessDetectionStatus[] | ProviderInstanceStatus[],
): string {
  if (!instanceId || instanceId === 'locallm') return 'LocalLM';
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
  if (!status?.models?.length) return undefined;
  if (activeModelId) {
    const exact = status.models.find(m => m.id === activeModelId);
    if (exact) return exact;
  }
  return (
    status.models.find(m => m.isDefault && !m.hidden) ??
    status.models.find(m => !m.hidden) ??
    status.models[0]
  );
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
