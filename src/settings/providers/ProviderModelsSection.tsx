import { OptionSelect } from '../../components/ui/OptionSelect';
import { Eye, EyeOff, RefreshCw, Star } from 'lucide-react';
import { EFFORT_LABELS } from '../../lib/providerHub';
import type {
  FavoriteProviderModel,
  HarnessReasoningEffort,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
} from '../../lib/types';
import { SettingsDetailSection, SettingsFieldRow } from '../SettingsLayout';

export function ProviderModelsSection({
  instance,
  status,
  favorites,
  refreshing,
  saving,
  nativeAvailable,
  onRefreshModels,
  onSelectModel,
  onSelectEffort,
  onToggleFavorite,
  onToggleHidden,
}: {
  instance: ProviderInstanceConfig;
  status: ProviderInstanceStatus | undefined;
  favorites: FavoriteProviderModel[];
  refreshing: boolean;
  saving: boolean;
  nativeAvailable: boolean;
  onRefreshModels: () => void;
  onSelectModel: (modelId: string) => void;
  onSelectEffort: (effort: HarnessReasoningEffort) => void;
  onToggleFavorite: (modelId: string) => void;
  onToggleHidden: (modelId: string) => void;
}) {
  const authenticated = status?.auth.status === 'authenticated';
  const models = authenticated ? status.models.filter(m => !m.isCustom) : [];
  const visibleCount = models.filter(m => !m.hidden).length;
  const active = models.find(m => !m.hidden && (instance.model ? m.id === instance.model : m.isDefault));
  const efforts = active?.supportedEfforts ?? [];

  return (
    <SettingsDetailSection
      title={status ? `Models (${visibleCount}/${models.length} visible)` : 'Models'}
      description="Only models available to this account are listed."
      action={
        <button
          type="button"
          className="secondary t3-compact-btn"
          aria-label={`Refresh ${instance.displayName} models`}
          disabled={!nativeAvailable || refreshing || !instance.enabled}
          onClick={onRefreshModels}
        >
          <RefreshCw size={12} className={refreshing ? 't3-spin' : ''} />
          {refreshing ? 'Discovering…' : 'Refresh models'}
        </button>
      }
    >
      {!status && instance.enabled ? (
        <div className="ph-empty-models" role="status">Checking this account’s models…</div>
      ) : models.length === 0 ? (
        <div className="ph-empty-models" role="status">
          {!instance.enabled
            ? 'Enable this provider to probe its live model catalog.'
            : !status?.installed
              ? 'Install this provider CLI (or set Binary path) to discover models automatically.'
              : status.verification
                ? 'Models will be available after Google verification. Retry the account check when you finish.'
              : !authenticated
                ? 'Authorize this provider above to discover its live available models.'
                : 'No models reported for this account. Try Refresh models.'}
        </div>
      ) : (
        <div className="t3-model-table" role="list" aria-label={`${instance.displayName} models`}>
          {models.map(model => {
            const isSelected = active?.id === model.id;
            const isStarred = favorites.some(
              f => f.instanceId === instance.id && f.modelId === model.id,
            );
            return (
              <div
                key={model.id}
                role="listitem"
                className={`t3-model-row ${model.hidden ? 'is-hidden' : ''}`}
              >
                <div className="t3-model-row-info">
                  <span className="t3-model-row-title">
                    <strong>{model.name}</strong>
                    <code className="t3-inline-code">{model.id}</code>
                    {isSelected && <span className="t3-pill active">Active</span>}
                  </span>
                  {model.supportedEfforts.length > 0 && (
                    <span className="t3-model-row-sub">
                      Reasoning: {model.supportedEfforts.map(e => EFFORT_LABELS[e] ?? e).join(' · ')}
                    </span>
                  )}
                </div>

                <div className="t3-model-row-actions">
                  {!isSelected && !model.hidden && (
                    <button
                      type="button"
                      className="secondary t3-compact-btn"
                      disabled={saving}
                      onClick={() => onSelectModel(model.id)}
                    >
                      Use
                    </button>
                  )}
                  <button
                    type="button"
                    className={`icon-button t3-star-btn ${isStarred ? 'starred' : ''}`}
                    aria-label={
                      isStarred
                        ? `Remove ${model.name} from favorites`
                        : `Add ${model.name} to favorites`
                    }
                    aria-pressed={isStarred}
                    disabled={saving}
                    onClick={() => onToggleFavorite(model.id)}
                  >
                    <Star size={14} fill={isStarred ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={
                      model.hidden
                        ? `Show ${model.name} in model picker`
                        : `Hide ${model.name} from model picker`
                    }
                    disabled={saving}
                    onClick={() => onToggleHidden(model.id)}
                  >
                    {model.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {efforts.length > 0 && <SettingsFieldRow
        htmlFor={`ph-effort-${instance.id}`}
        label="Default reasoning effort"
        description="Applied when this provider runs a model with configurable reasoning."
        control={
          <OptionSelect
            id={`ph-effort-${instance.id}`}
            label={`${instance.displayName} reasoning effort`}
            value={instance.reasoningEffort}
            disabled={saving}
            onChange={level => onSelectEffort(level as HarnessReasoningEffort)}
          >
            <option value="">Model default</option>
            {efforts.map(level => <option key={level} value={level}>{EFFORT_LABELS[level] ?? level}</option>)}
          </OptionSelect>
        }
      />}
    </SettingsDetailSection>
  );
}
