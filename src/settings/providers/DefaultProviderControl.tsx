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
import { OptionSelect } from '../../components/ui/OptionSelect';

export interface DefaultProviderControlProps {
  config: ProviderHubConfig;
  statuses: ProviderInstanceStatus[];
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  busy?: boolean;
  nativeAvailable: boolean;
  onSelectDefaultProvider: (instanceId: string) => void | Promise<void>;
  onSelectDefaultExternalModel: (instanceId: string, modelId: string) => void | Promise<void>;
  onSelectDefaultBuiltInModel?: (selection: ModelSelection) => void | Promise<void>;
  onOpenHarnesses?: () => void;
  onOpenApiProviders?: () => void;
  variant?: 'settings' | 'banner';
}

export function DefaultProviderControl({
  config,
  statuses,
  providers,
  preferredModel,
  busy = false,
  nativeAvailable,
  onSelectDefaultProvider,
  onSelectDefaultExternalModel,
  onSelectDefaultBuiltInModel,
  onOpenHarnesses,
  onOpenApiProviders,
  variant = 'settings',
}: DefaultProviderControlProps) {
  const disabled = busy || !nativeAvailable;
  const summary = resolveDefaultProviderSummary({
    config,
    statuses,
    providers,
    preferredModel,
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
  );
  const builtInValue = encodeBuiltInModelOption(preferredModel);

  const providerSelect = (
    <OptionSelect
      id="default-provider-select"
      label="Default provider"
      value={summary.instanceId}
      disabled={disabled}
      onChange={e => void onSelectDefaultProvider(e)}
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
      <option value="lmcode">LM Code (API providers)</option>
    </OptionSelect>
  );

  const modelSelect = summary.isBuiltIn ? (
    onSelectDefaultBuiltInModel ? (
      <OptionSelect
        id="default-model-select"
        label="Default model"
        value={builtInValue}
        disabled={disabled}
        onChange={e =>
          void onSelectDefaultBuiltInModel(decodeBuiltInModelOption(e))
        }
      >
        {!preferredModel?.providerId && <option disabled value={builtInValue}>Choose a model</option>}
        {builtInOptions.map(opt => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </OptionSelect>
    ) : null
  ) : (
    <OptionSelect
      id="default-model-select"
      label="Default model"
      value={configuredExternalModel}
      disabled={disabled || !!activeExternalStatus?.verification || (externalModels.length === 0 && !configuredExternalModel)}
      onChange={e =>
        void onSelectDefaultExternalModel(summary.instanceId, e)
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
    </OptionSelect>
  );

  if (variant === 'banner') {
    return (
      <div className="ph-default-bar" role="region" aria-label="Default provider and model">
        <div className="ph-default-bar-copy">
          <span className="ph-default-bar-label">Default for new threads</span>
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
        <h2 id="default-provider-heading">New threads</h2>
        <p>New threads start with <strong>{summary.providerLabel} · {summary.modelLabel}</strong></p>
      </div>
      <div className="preference-group">
        <div className="preference-row">
          <div className="preference-copy">
            <label className="preference-title" htmlFor="default-provider-select">
              Provider
            </label>
            <span className="preference-desc">
              A connected agent, or LM Code with your own API keys.
            </span>
          </div>
          {providerSelect}
        </div>
        {modelSelect && (
          <div className="preference-row">
            <div className="preference-copy">
              <label className="preference-title" htmlFor="default-model-select">
                Model
              </label>
              <span className="preference-desc">
                {summary.isBuiltIn
                  ? 'Choose a verified API model.'
                  : externalModels.length > 0
                    ? `Model used when starting a new thread with ${summary.providerLabel}.`
                    : `Sign in or enable ${summary.providerLabel} in Connected agents to choose a specific model.`}
              </span>
            </div>
            {modelSelect}
          </div>
        )}
      </div>
      <div className="general-default-footer">
        {(onOpenHarnesses || onOpenApiProviders) && (
          <div className="general-default-links">
            {onOpenHarnesses && (
              <button
                type="button"
                className="secondary t3-compact-btn"
                onClick={onOpenHarnesses}
              >
                Manage agents
              </button>
            )}
            {onOpenApiProviders && (
              <button
                type="button"
                className="secondary t3-compact-btn"
                onClick={onOpenApiProviders}
              >
                Manage API providers
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
