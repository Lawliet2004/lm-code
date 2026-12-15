import { Cpu } from 'lucide-react';
import {
  decodeBuiltInModelOption,
  encodeBuiltInModelOption,
  formatDriverLabel,
  listBuiltInDefaultModelOptions,
  resolveDefaultProviderSummary,
} from '../../lib/providerHub';
import type {
  ModelSelection,
  ProviderConnection,
  ProviderHubConfig,
  ProviderInstanceStatus,
} from '../../lib/types';

export interface DefaultProviderControlProps {
  config: ProviderHubConfig;
  statuses: ProviderInstanceStatus[];
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
  busy?: boolean;
  nativeAvailable: boolean;
  onSelectDefaultProvider: (instanceId: string) => void | Promise<void>;
  onSelectDefaultExternalModel: (instanceId: string, modelId: string) => void | Promise<void>;
  onSelectDefaultBuiltInModel?: (selection: ModelSelection) => void | Promise<void>;
  onOpenHarnesses?: () => void;
  onOpenApiProviders?: () => void;
  onOpenModels?: () => void;
  variant?: 'settings' | 'banner';
}

export function DefaultProviderControl({
  config,
  statuses,
  providers,
  preferredModel,
  runtimeModelPath,
  busy = false,
  nativeAvailable,
  onSelectDefaultProvider,
  onSelectDefaultExternalModel,
  onSelectDefaultBuiltInModel,
  onOpenHarnesses,
  onOpenApiProviders,
  onOpenModels,
  variant = 'settings',
}: DefaultProviderControlProps) {
  const disabled = busy || !nativeAvailable;
  const summary = resolveDefaultProviderSummary({
    config,
    statuses,
    providers,
    preferredModel,
    runtimeModelPath,
  });

  const activeExternalInstance = summary.isBuiltIn
    ? undefined
    : config.instances.find(i => i.id === summary.instanceId);
  const activeExternalStatus = summary.isBuiltIn
    ? undefined
    : statuses.find(s => s.instanceId === summary.instanceId);
  const externalModels = (activeExternalStatus?.models ?? []).filter(
    m => !m.hidden && !m.isCustom,
  );
  const statusDefaultModel =
    externalModels.find(m => m.isDefault) ?? externalModels[0];
  const configuredExternalModel = activeExternalInstance?.model?.trim() ?? '';
  const hasMissingConfiguredExternal =
    Boolean(configuredExternalModel) &&
    !externalModels.some(m => m.id === configuredExternalModel);

  const builtInOptions = listBuiltInDefaultModelOptions(
    providers,
    preferredModel,
    runtimeModelPath,
  );
  const builtInValue = encodeBuiltInModelOption(preferredModel);

  const providerSelect = (
    <select
      id="default-provider-select"
      aria-label="Default provider"
      value={summary.instanceId}
      disabled={disabled}
      onChange={e => void onSelectDefaultProvider(e.target.value)}
    >
      {config.instances.map(inst => {
        const st = statuses.find(s => s.instanceId === inst.id);
        const name = inst.displayName.trim() || formatDriverLabel(inst.driver);
        const stateHint = !inst.enabled
          ? ' (disabled)'
          : !st
            ? ' (checking…)'
            : !st.installed
              ? ' (not installed)'
              : st.verification ? ' (verification required)'
              : !st.connected
                ? ' (sign in required)'
                : variant === 'banner'
                  ? ' (connected)'
                  : '';
        return (
          <option key={inst.id} value={inst.id}>
            {name}
            {stateHint}
          </option>
        );
      })}
      <option value="locallm">LM Code (API providers &amp; local models)</option>
    </select>
  );

  const modelSelect = summary.isBuiltIn ? (
    onSelectDefaultBuiltInModel ? (
      <select
        id="default-model-select"
        aria-label="Default model"
        value={builtInValue}
        disabled={disabled}
        onChange={e =>
          void onSelectDefaultBuiltInModel(decodeBuiltInModelOption(e.target.value))
        }
      >
        {builtInOptions.map(opt => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    ) : null
  ) : (
    <select
      id="default-model-select"
      aria-label="Default model"
      value={configuredExternalModel}
      disabled={disabled || !!activeExternalStatus?.verification || (externalModels.length === 0 && !configuredExternalModel)}
      onChange={e =>
        void onSelectDefaultExternalModel(summary.instanceId, e.target.value)
      }
    >
      <option value="">
        {statusDefaultModel
          ? `Provider default (${statusDefaultModel.name})`
          : 'Provider default'}
      </option>
      {externalModels.map(model => (
        <option key={model.id} value={model.id}>
          {model.name}
        </option>
      ))}
      {hasMissingConfiguredExternal && (
        <option value={configuredExternalModel}>{configuredExternalModel}</option>
      )}
    </select>
  );

  if (variant === 'banner') {
    return (
      <div className="ph-default-bar" role="region" aria-label="Default provider and model">
        <div className="ph-default-bar-copy">
          <span className="ph-default-bar-label">Default for new chats</span>
          <strong className="ph-default-bar-summary">
            {summary.providerLabel} · {summary.modelLabel}
          </strong>
        </div>
        <div className="ph-default-bar-controls">
          <label className="ph-default-field">
            <span className="sr-only">Default provider</span>
            {providerSelect}
          </label>
          {modelSelect && (
            <label className="ph-default-field">
              <span className="sr-only">Default model</span>
              {modelSelect}
            </label>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="preference-section" aria-labelledby="default-provider-heading">
      <div className="preference-section-heading">
        <h2 id="default-provider-heading"><Cpu size={17} aria-hidden="true" />Default provider &amp; model</h2>
        <p>Choose which provider and model new chats start with.</p>
      </div>
      <div className="preference-group">
        <div className="preference-row">
          <div className="preference-copy">
            <label className="preference-title" htmlFor="default-provider-select">
              Default provider
            </label>
            <span className="preference-desc">
              Switch between ChatGPT, Antigravity, Claude, Grok, OpenCode, or LM Code.
            </span>
          </div>
          {providerSelect}
        </div>
        {modelSelect && (
          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="default-model-select">
                Default model
              </label>
              <span className="preference-desc">
                {summary.isBuiltIn
                  ? 'Choose a verified API provider model or your local llama.cpp runtime.'
                  : externalModels.length > 0
                    ? `Model used when starting a new chat with ${summary.providerLabel}.`
                    : `Sign in or enable ${summary.providerLabel} in Connected agents to choose a specific model.`}
              </span>
            </div>
            {modelSelect}
          </div>
        )}
      </div>
      <div className="general-default-footer">
        <p className="preference-footnote">
          New chats start with <strong>{summary.providerLabel}</strong> ·{' '}
          <strong>{summary.modelLabel}</strong>.
        </p>
        {(onOpenHarnesses || onOpenApiProviders || onOpenModels) && (
          <div className="general-default-links">
            {onOpenHarnesses && (
              <button
                type="button"
                className="secondary t3-compact-btn"
                onClick={onOpenHarnesses}
              >
                Connected agents
              </button>
            )}
            {onOpenApiProviders && (
              <button
                type="button"
                className="secondary t3-compact-btn"
                onClick={onOpenApiProviders}
              >
                API providers
              </button>
            )}
            {onOpenModels && (
              <button
                type="button"
                className="secondary t3-compact-btn"
                onClick={onOpenModels}
              >
                Local models
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
