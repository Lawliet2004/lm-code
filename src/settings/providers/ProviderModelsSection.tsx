import { useState } from 'react';
import { Eye, EyeOff, Plus, RefreshCw, Star, Trash2 } from 'lucide-react';
import { EFFORT_LABELS } from '../../lib/providerHub';
import type {
  FavoriteProviderModel,
  HarnessReasoningEffort,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
} from '../../lib/types';
import { SettingsDetailSection, SettingsFieldRow } from '../SettingsLayout';

const ALL_EFFORTS: { value: HarnessReasoningEffort; label: string }[] = [
  { value: '', label: 'Model default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra High' },
  { value: 'max', label: 'Max' },
];

/** Dynamically discovered models section. Zero hardcoded fallback lists. */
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
  onAddCustomModel,
  onRemoveCustomModel,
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
  onAddCustomModel: (id: string, name: string) => void;
  onRemoveCustomModel: (modelId: string) => void;
}) {
  const [customId, setCustomId] = useState('');
  const [customName, setCustomName] = useState('');

  const models = status?.models ?? [];
  const visibleCount = models.filter(m => !m.hidden).length;
  const authenticated = status?.auth.status === 'authenticated';

  function handleAddCustom() {
    const id = customId.trim();
    if (!id) return;
    onAddCustomModel(id, customName.trim() || id);
    setCustomId('');
    setCustomName('');
  }

  return (
    <SettingsDetailSection
      title={`Models (${visibleCount}/${models.length} visible)`}
      description="Discovered live from this authorized provider instance. No static model lists are hardcoded."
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
      {models.length === 0 ? (
        <div className="ph-empty-models" role="status">
          {!instance.enabled
            ? 'Enable this provider to probe its live model catalog.'
            : !status?.installed
              ? 'Install this provider CLI (or set Binary path) to discover models automatically.'
              : !authenticated
                ? 'Authorize this provider above to discover its live available models.'
                : 'No models were reported by the CLI yet. Click Refresh models or add a custom model ID below.'}
        </div>
      ) : (
        <div className="t3-model-table" role="list" aria-label={`${instance.displayName} models`}>
          {models.map(model => {
            const isSelected =
              instance.model === model.id || (!instance.model && model.isDefault);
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
                    {model.isCustom && <span className="t3-pill">Custom</span>}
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
                  {model.isCustom && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Delete custom model ${model.name}`}
                      disabled={saving}
                      onClick={() => onRemoveCustomModel(model.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <SettingsFieldRow
        htmlFor={`ph-effort-${instance.id}`}
        label="Default reasoning effort"
        description="Applied when this provider runs a model with configurable reasoning."
        control={
          <select
            id={`ph-effort-${instance.id}`}
            aria-label={`${instance.displayName} reasoning effort`}
            value={instance.reasoningEffort}
            disabled={saving}
            onChange={e => onSelectEffort(e.target.value as HarnessReasoningEffort)}
          >
            {ALL_EFFORTS.map(opt => (
              <option key={opt.value || 'default'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        }
      />

      <div className="t3-alias-row">
        <input
          type="text"
          aria-label={`${instance.displayName} custom model ID`}
          placeholder="Add custom model ID (e.g. gateway or alias slug)"
          value={customId}
          disabled={saving}
          onChange={e => setCustomId(e.target.value)}
        />
        <input
          type="text"
          aria-label={`${instance.displayName} custom model name`}
          placeholder="Display name (optional)"
          value={customName}
          disabled={saving}
          onChange={e => setCustomName(e.target.value)}
        />
        <button
          type="button"
          className="secondary t3-compact-btn"
          disabled={saving || !customId.trim()}
          onClick={handleAddCustom}
        >
          <Plus size={13} /> Add model
        </button>
      </div>
    </SettingsDetailSection>
  );
}
