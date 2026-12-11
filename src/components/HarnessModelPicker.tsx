import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, Cpu, RefreshCw, Search, Star, X } from 'lucide-react';
import { modelLabel as localModelLabel } from '../lib/localModels';
import { isSubscriptionFormat, remoteModelReady } from '../lib/providers';
import {
  EFFORT_LABELS as PROVIDER_EFFORT_LABELS,
  formatInstanceDisplayName,
  formatProviderVersion,
  resolveModelInfo,
} from '../lib/providerHub';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import type {
  ExternalHarnessConfig,
  FavoriteModel,
  HarnessDetectionStatus,
  HarnessKind,
  HarnessModelInfo,
  HarnessReasoningEffort,
  HarnessSelectionChange,
  InstalledModel,
  ModelSelection,
  ProviderConnection,
} from '../lib/types';

export const EFFORT_LABELS = PROVIDER_EFFORT_LABELS;

export function formatHarnessName(
  kind: HarnessKind,
  harnesses?: HarnessDetectionStatus[],
): string {
  return formatInstanceDisplayName(kind, harnesses);
}

export function resolveActiveModelInfo(
  harnesses: HarnessDetectionStatus[] | undefined,
  activeHarness: HarnessKind,
  activeModelId: string | null | undefined,
): HarnessModelInfo | undefined {
  return resolveModelInfo(harnesses, activeHarness, activeModelId);
}

export function HarnessModelPicker({
  externalHarnesses,
  externalHarnessConfig,
  activeHarness,
  activeHarnessModel,
  activeHarnessEffort,
  onSelectHarnessSelection,
  onToggleFavorite,
  onRefreshHarnesses,
  refreshingHarnesses,
  providers,
  downloadedModels,
  libraryError,
  onSelectModel,
  onConfigureLocalModel,
  onConfigureHarnesses,
  onConfigure,
  onClose,
}: {
  externalHarnesses?: HarnessDetectionStatus[];
  externalHarnessConfig?: ExternalHarnessConfig | null;
  activeHarness: HarnessKind;
  activeHarnessModel?: string | null;
  activeHarnessEffort?: string | null;
  onSelectHarnessSelection?: (selection: HarnessSelectionChange) => Promise<void>;
  onToggleFavorite?: (fav: FavoriteModel) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  refreshingHarnesses?: boolean;
  providers?: ProviderConnection[];
  downloadedModels: InstalledModel[];
  libraryError?: string;
  onSelectModel?: (selection: ModelSelection) => Promise<void>;
  onConfigureLocalModel?: (filename: string) => void;
  onConfigureHarnesses?: () => void;
  onConfigure: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();

  const favorites = externalHarnessConfig?.favorites ?? [];
  const isFavorited = (harness: HarnessKind, modelId: string) =>
    favorites.some(f => f.harness === harness && f.modelId === modelId);

  // Dynamically derive provider sections from live detected instances — zero hardcoded catalog.
  const harnessSections = useMemo(() => {
    return (externalHarnesses ?? [])
      .map(status => {
        const connectorCfg = externalHarnessConfig?.connectors?.[status.id];
        const enabled = connectorCfg ? connectorCfg.enabled : status.enabled;
        const allModels = (status.models ?? []).filter(m => !m.hidden);
        const filteredModels = needle
          ? allModels.filter(
              m =>
                m.name.toLowerCase().includes(needle) ||
                m.id.toLowerCase().includes(needle) ||
                m.description.toLowerCase().includes(needle) ||
                status.name.toLowerCase().includes(needle) ||
                status.id.toLowerCase().includes(needle) ||
                (status.authLabel?.toLowerCase().includes(needle) ?? false),
            )
          : allModels;
        return {
          status,
          enabled,
          models: filteredModels,
          allModels,
          // Backend decides connection; unconnected providers never appear.
          visible: enabled && status.connected === true && filteredModels.length > 0,
        };
      })
      .filter(section => section.visible);
  }, [externalHarnesses, externalHarnessConfig, needle]);

  const favoriteItems = useMemo(() => {
    return favorites
      .map(fav => {
        const status = externalHarnesses?.find(h => h.id === fav.harness);
        const model = status?.models?.find(m => m.id === fav.modelId);
        const displayName = model?.name ?? fav.modelId;
        const harnessName = formatHarnessName(fav.harness, externalHarnesses);
        return {
          fav,
          driver: status?.driver ?? fav.harness,
          model,
          displayName,
          harnessName,
          installed: status?.installed ?? true,
          connected: status?.connected === true && Boolean(model),
        };
      })
      .filter(item => item.connected)
      .filter(item => {
        if (!needle) return true;
        return (
          item.displayName.toLowerCase().includes(needle) ||
          item.fav.modelId.toLowerCase().includes(needle) ||
          item.harnessName.toLowerCase().includes(needle)
        );
      });
  }, [favorites, externalHarnesses, needle]);

  const completedLocalModels = useMemo(() => {
    const completed = downloadedModels.filter(m => m.complete);
    if (!needle) return completed;
    return completed.filter(
      m =>
        localModelLabel(m.filename).toLowerCase().includes(needle) ||
        m.filename.toLowerCase().includes(needle) ||
        'local'.includes(needle),
    );
  }, [downloadedModels, needle]);

  const filteredProviders = useMemo(() => {
    return (providers ?? [])
      .filter(p => p.verified)
      .map(p => ({
        provider: p,
        models: needle
          ? p.models.filter(
              m =>
                m.id.toLowerCase().includes(needle) ||
                p.name.toLowerCase().includes(needle),
            )
          : p.models,
      }))
      .filter(group => group.models.length > 0);
  }, [providers, needle]);

  const showLocalRuntime =
    !needle || 'local model llama.cpp native'.includes(needle);

  const hasAnyMatches =
    favoriteItems.length > 0 ||
    harnessSections.length > 0 ||
    showLocalRuntime ||
    completedLocalModels.length > 0 ||
    filteredProviders.length > 0;

  function chooseHarnessModel(harness: HarnessKind, model?: HarnessModelInfo) {
    if (!onSelectHarnessSelection) return;
    const nextEffort = (
      activeHarness === harness && activeHarnessEffort
        ? activeHarnessEffort
        : model?.defaultEffort ?? ''
    ) as HarnessReasoningEffort;
    void onSelectHarnessSelection({
      harness,
      model: model?.id ?? '',
      reasoningEffort:
        model &&
        model.supportedEfforts.length > 0 &&
        nextEffort &&
        model.supportedEfforts.includes(nextEffort)
          ? nextEffort
          : (model?.defaultEffort as HarnessReasoningEffort | undefined) ?? '',
    });
    onClose();
  }

  return (
    <div className="t3-model-picker-content">
      <div className="composer-model-header">
        <span className="t3-picker-title">Select model</span>
        <div className="t3-picker-header-actions">
          {onRefreshHarnesses && (
            <button
              type="button"
              className="icon-button t3-picker-action-btn"
              aria-label="Refresh provider models"
              title="Refresh models"
              disabled={refreshingHarnesses}
              onClick={() => void onRefreshHarnesses()}
            >
              <RefreshCw size={13} className={refreshingHarnesses ? 't3-spin' : ''} />
            </button>
          )}
          <button
            type="button"
            className="icon-button t3-picker-action-btn"
            aria-label="Close model picker"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="t3-picker-search">
        <Search size={13} className="t3-picker-search-icon" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search models or providers"
          placeholder="Search models or providers…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="icon-button t3-picker-search-clear"
            aria-label="Clear model search"
            onClick={() => setQuery('')}
          >
            <X size={12} />
          </button>
        )}
      </div>

      <div className="composer-model-list">
        {libraryError && (
          <p className="error" role="alert">
            {libraryError}
          </p>
        )}

        {onSelectHarnessSelection && favoriteItems.length > 0 && (
          <div className="composer-provider-group">
            <div className="t3-picker-group-head">
              <span className="t3-picker-group-icon is-fav" aria-hidden="true">
                <Star size={11} fill="currentColor" />
              </span>
              <span className="composer-provider-title">Favorites</span>
            </div>
            {favoriteItems.map(item => {
              const selected =
                activeHarness === item.fav.harness &&
                (activeHarnessModel === item.fav.modelId ||
                  (!activeHarnessModel && item.model?.isDefault));
              return (
                <div key={`fav-${item.fav.harness}-${item.fav.modelId}`} className="t3-picker-row">
                  <button
                    type="button"
                    className={`composer-model-option t3-picker-option ${selected ? 'selected' : ''}`}
                    onClick={() =>
                      chooseHarnessModel(
                        item.fav.harness,
                        item.model ?? {
                          id: item.fav.modelId,
                          name: item.displayName,
                          description: '',
                          isDefault: false,
                          isCustom: false,
                          hidden: false,
                          supportedEfforts: [],
                          defaultEffort: null,
                        },
                      )
                    }
                  >
                    <span className="t3-picker-option-main">
                      <strong>{item.displayName}</strong>
                      <small>{item.harnessName}</small>
                    </span>
                    {selected && (
                      <span className="t3-picker-check" aria-hidden="true">
                        <Check size={13} />
                      </span>
                    )}
                  </button>
                  {onToggleFavorite && (
                    <button
                      type="button"
                      className="icon-button t3-star-btn starred"
                      aria-label={`Remove ${item.displayName} from favorites`}
                      onClick={() => void onToggleFavorite(item.fav)}
                    >
                      <Star size={13} fill="currentColor" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {onSelectHarnessSelection && !needle && harnessSections.length === 0 && (
          <p className="t3-picker-empty" role="status">
            Connect a provider in Settings → Connections
          </p>
        )}

        {onSelectHarnessSelection &&
          harnessSections.map(({ status, models }) => {
            const dotClass = status.installed
              ? status.authDetected
                ? 'ready'
                : 'warn'
              : '';
            const activeDefaultModel = resolveActiveModelInfo(
              externalHarnesses,
              status.id,
              activeHarness === status.id ? activeHarnessModel : undefined,
            );
            const versionLabel = formatProviderVersion(status.version);
            const metaText = status.installed
              ? [status.protocol, versionLabel].filter(Boolean).join(' · ')
              : 'CLI not found';
            return (
              <div key={status.id} className="composer-provider-group">
                <div className="t3-picker-group-head">
                  <span className="t3-picker-group-icon" aria-hidden="true">
                    <ProviderIcon driver={status.driver ?? status.id} size={13} />
                  </span>
                  <span className={`t3-status-dot ${dotClass}`} aria-hidden="true" />
                  <span className="composer-provider-title">{status.name}</span>
                  {metaText && <span className="t3-picker-group-meta">{metaText}</span>}
                </div>

                {models.length > 0 ? (
                  models.map(model => {
                    const selected =
                      activeHarness === status.id &&
                      (activeHarnessModel
                        ? activeHarnessModel === model.id
                        : activeDefaultModel?.id === model.id);
                    const starred = isFavorited(status.id, model.id);
                    return (
                      <div key={`${status.id}-${model.id}`} className="t3-picker-row">
                        <button
                          type="button"
                          className={`composer-model-option t3-picker-option ${selected ? 'selected' : ''}`}
                          onClick={() => chooseHarnessModel(status.id, model)}
                        >
                          <span className="t3-picker-option-main">
                            <strong>
                              <span className="t3-picker-option-name">{model.name}</span>
                              {model.isCustom && <span className="t3-pill">Custom</span>}
                            </strong>
                            <small>{model.description || model.id}</small>
                          </span>
                          {selected && (
                            <span className="t3-picker-check" aria-hidden="true">
                              <Check size={13} />
                            </span>
                          )}
                        </button>
                        {onToggleFavorite && (
                          <button
                            type="button"
                            className={`icon-button t3-star-btn ${starred ? 'starred' : ''}`}
                            aria-label={
                              starred ? `Unstar ${model.name}` : `Star ${model.name}`
                            }
                            aria-pressed={starred}
                            onClick={() =>
                              void onToggleFavorite({ harness: status.id, modelId: model.id })
                            }
                          >
                            <Star size={13} fill={starred ? 'currentColor' : 'none'} />
                          </button>
                        )}
                      </div>
                    );
                  })
                ) : !status.installed || !status.authDetected ? (
                  <button
                    type="button"
                    className="composer-model-option t3-picker-option"
                    onClick={() => {
                      if (onConfigureHarnesses) {
                        onClose();
                        onConfigureHarnesses();
                      } else {
                        chooseHarnessModel(status.id);
                      }
                    }}
                  >
                    <span className="t3-picker-option-main">
                      <strong>
                        {status.installed
                          ? `Authorize ${status.name}`
                          : `${status.name} not installed`}
                      </strong>
                      <small>
                        {status.installed
                          ? 'Sign in under Providers to load live models'
                          : 'Install the official CLI or set binary path in Providers'}
                      </small>
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`composer-model-option t3-picker-option ${activeHarness === status.id ? 'selected' : ''}`}
                    onClick={() => chooseHarnessModel(status.id)}
                  >
                    <span className="t3-picker-option-main">
                      <strong>{status.name} (CLI default)</strong>
                      <small>
                        {status.authLabel || 'Authenticated · Official CLI connector'}
                      </small>
                    </span>
                    {activeHarness === status.id && (
                      <span className="t3-picker-check" aria-hidden="true">
                        <Check size={13} />
                      </span>
                    )}
                  </button>
                )}
              </div>
            );
          })}

        {(showLocalRuntime || completedLocalModels.length > 0 || filteredProviders.length > 0) && (
          <div className="composer-provider-group">
            <div className="t3-picker-group-head">
              <span className="t3-picker-group-icon" aria-hidden="true">
                <Cpu size={12} />
              </span>
              <span className="composer-provider-title">Local &amp; API Providers</span>
            </div>
            {onConfigureLocalModel &&
              completedLocalModels.map(model => (
                <button
                  type="button"
                  className="composer-model-option t3-picker-option"
                  key={model.id}
                  onClick={() => {
                    onClose();
                    onConfigureLocalModel(model.id);
                  }}
                >
                  <span className="t3-picker-option-main">
                    <strong>{localModelLabel(model.filename)}</strong>
                    <small>{model.repo ?? 'Local GGUF'} · Use model</small>
                  </span>
                </button>
              ))}
            {showLocalRuntime && (
              <button
                type="button"
                className={`composer-model-option t3-picker-option ${activeHarness === 'locallm' ? 'selected' : ''}`}
                onClick={() => {
                  if (activeHarness !== 'locallm') {
                    void onSelectHarnessSelection?.({ harness: 'locallm' });
                  }
                  void onSelectModel?.({ providerId: null, modelId: '' });
                  onClose();
                }}
              >
                <span className="t3-picker-option-main">
                  <strong>Local model</strong>
                  <small>llama.cpp local runtime</small>
                </span>
                {activeHarness === 'locallm' && (
                  <span className="t3-picker-check" aria-hidden="true">
                    <Check size={13} />
                  </span>
                )}
              </button>
            )}
          </div>
        )}

        {filteredProviders.map(({ provider: p, models }) => (
          <div key={p.id} className="composer-provider-group">
            <div className="t3-picker-group-head">
              <span className="composer-provider-title">{p.name}</span>
            </div>
            {models.map(m => {
              const ready = remoteModelReady(p, m);
              return (
                <button
                  key={m.id}
                  type="button"
                  className="composer-model-option t3-picker-option"
                  disabled={!ready}
                  title={
                    ready
                      ? undefined
                      : isSubscriptionFormat(p.apiFormat)
                        ? 'Subscription providers are not selectable in this build'
                        : !m.contextLength
                          ? 'Set a context capacity in Models & runtime to use this model'
                          : 'Add an API key in Models & runtime to use this model'
                  }
                  onClick={() => {
                    if (activeHarness !== 'locallm') {
                      void onSelectHarnessSelection?.({ harness: 'locallm' });
                    }
                    void onSelectModel?.({ providerId: p.id, modelId: m.id });
                    onClose();
                  }}
                >
                  <span className="t3-picker-option-main">
                    <strong>{m.id}</strong>
                    <small>
                      {m.contextLength
                        ? `${(m.contextLength / 1024).toFixed(0)}k context capacity`
                        : 'Context not configured'}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        ))}

        {needle && !hasAnyMatches && (
          <p className="t3-picker-empty" role="status">
            No models matching “{query.trim()}”
          </p>
        )}
      </div>

      <div className="composer-model-footer">
        {onConfigureHarnesses && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onConfigureHarnesses();
            }}
          >
            <span>Providers</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            onConfigure();
          }}
        >
          <span>Models &amp; runtime</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
