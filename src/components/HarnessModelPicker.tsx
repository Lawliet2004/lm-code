import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, Cloud, Cpu, Pencil, Pin, RefreshCw, Search, Star, X } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { modelLabel as localModelLabel } from '../lib/localModels';
import { isSubscriptionFormat, remoteModelReady } from '../lib/providers';
import {
  EFFORT_LABELS as PROVIDER_EFFORT_LABELS,
  formatInstanceDisplayName,
  accountSubtitle,
  transientAgentError,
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
  initialAccount,
  activeHarnessModel,
  activeHarnessEffort,
  preferredModel,
  onSelectHarnessSelection,
  onSetDefaultProvider,
  onToggleFavorite,
  onRefreshHarnesses,
  refreshingHarnesses,
  providers,
  downloadedModels,
  libraryError,
  onSelectModel,
  onConfigureLocalModel,
  onConfigureHarnesses,
  onConfigureApi,
  modelSelection,
  onConfigure,
  onClose,
}: {
  externalHarnesses?: HarnessDetectionStatus[];
  externalHarnessConfig?: ExternalHarnessConfig | null;
  activeHarness: HarnessKind;
  initialAccount?: string;
  activeHarnessModel?: string | null;
  activeHarnessEffort?: string | null;
  preferredModel?: ModelSelection;
  onSelectHarnessSelection?: (selection: HarnessSelectionChange) => Promise<void>;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) => Promise<void>;
  onToggleFavorite?: (fav: FavoriteModel) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  refreshingHarnesses?: boolean;
  providers?: ProviderConnection[];
  downloadedModels: InstalledModel[];
  libraryError?: string;
  onSelectModel?: (selection: ModelSelection) => Promise<void>;
  onConfigureLocalModel?: (filename: string) => void;
  modelSelection?: ModelSelection;
  onConfigureApi?: () => void;
  onConfigureHarnesses?: (account?: string) => void;
  onConfigure: () => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();

  const [account, setAccount] = useState(initialAccount ?? activeHarness);
  const [apiId, setApiId] = useState(modelSelection?.providerId ?? null);
  const [defaultBusy, setDefaultBusy] = useState(false);
  const [defaultNotice, setDefaultNotice] = useState('');
  const [defaultError, setDefaultError] = useState('');
  function chooseAccount(id: string, providerId: string | null = null) {
    setApiId(providerId);
    setAccount(id);
    setQuery('');
    setDefaultNotice('');
    setDefaultError('');
  }
  const connected = (externalHarnesses ?? []).filter(status => status.connected && status.enabled);
  const selectedAccount = connected.find(item => item.id === account);
  const builtIn = account === 'locallm';
  const defaultHarness = externalHarnessConfig?.defaultHarness || 'locallm';
  const savedPreferred = preferredModel ?? modelSelection;
  const favorites = externalHarnessConfig?.favorites ?? [];
  const isFavorited = (harness: HarnessKind, modelId: string) =>
    favorites.some(f => f.harness === harness && f.modelId === modelId);
  const configuredDefaultModel = (id: string) =>
    externalHarnessConfig?.connectors[id]?.model ||
    resolveActiveModelInfo(externalHarnesses, id, null)?.id ||
    '';

  async function handleSetDefault(
    instanceId: string,
    options: { modelId?: string; preferredModel?: ModelSelection } | undefined,
    label: string,
  ) {
    if (!onSetDefaultProvider || defaultBusy) return;
    setDefaultBusy(true);
    setDefaultError('');
    setDefaultNotice('');
    try {
      await onSetDefaultProvider(instanceId, options);
      setDefaultNotice(`Default for new chats: ${label}`);
    } catch (e) {
      setDefaultError(errorMessage(e));
    } finally {
      setDefaultBusy(false);
    }
  }

  const words = needle.split(/[\s-]+/).filter(Boolean);
  const catalogs = connected.flatMap(status => {
    if (!needle && status.id !== account) return [];
    const models = status.models.filter(model => {
      const text = [model.name, model.id, model.description, status.name, status.driver].join(' ').toLowerCase();
      return !model.hidden && !model.isCustom && words.every(word => text.includes(word));
    });
    if (needle && !models.length) return [];
    return [{ status, models, starred: models.filter(model => isFavorited(status.id, model.id)) }];
  });
  const apiProviders = (providers ?? []).filter(p => p.verified && !isSubscriptionFormat(p.apiFormat) && p.models.length);
  const selectedApi = builtIn && apiProviders.find(p => p.id === apiId);
  const showLocal = !!needle || (builtIn && !selectedApi);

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

  const filteredProviders = apiProviders
    .filter(p => needle || (selectedApi && selectedApi.id === p.id))
    .map(provider => ({
      provider,
      models: provider.models.filter(m => words.every(word => (provider.name + ' ' + m.id).toLowerCase().includes(word))),
    }))
    .filter(group => group.models.length > 0);

  const showLocalRuntime = !needle || 'local model llama.cpp native'.includes(needle);
  const hasAnyMatches = catalogs.length || showLocalRuntime || completedLocalModels.length || filteredProviders.length;
  const localActive = activeHarness === 'locallm' && !modelSelection?.providerId;

  function modelRow(status: HarnessDetectionStatus, model: HarnessModelInfo, favorite = false) {
    const selected = activeHarness === status.id &&
      (activeHarnessModel || resolveActiveModelInfo(externalHarnesses, status.id, null)?.id) === model.id;
    const isDefaultModel = status.id === defaultHarness && configuredDefaultModel(status.id) === model.id;
    const pinned = isFavorited(status.id, model.id);
    const subtitle = model.description || (model.name === model.id ? '' : model.id);
    return (
      <div key={JSON.stringify([status.id, model.id])} className="t3-picker-row">
        <button type="button" className={`composer-model-option t3-picker-option ${selected ? 'selected' : ''}`}
          aria-pressed={selected} title={`${status.name} · ${model.name}`} onClick={() => chooseHarnessModel(status.id, model)}>
          <span className="t3-picker-option-main">
            <strong>
              <span className="t3-picker-option-name">{model.name}</span>
              {isDefaultModel && <span className="t3-picker-default-badge">Default</span>}
            </strong>
            {subtitle && <small>{subtitle}</small>}
          </span>
          {selected && <Check size={14} aria-hidden />}
        </button>
        {onSetDefaultProvider && !isDefaultModel && (
          <button
            type="button"
            className="icon-button t3-default-btn"
            aria-label={`Set ${model.name} as default`}
            title={`Use ${status.name} · ${model.name} as default for new chats`}
            disabled={defaultBusy}
            onClick={() => void handleSetDefault(status.id, { modelId: model.id }, `${status.name} · ${model.name}`)}
          >
            <Pin size={13} />
          </button>
        )}
        {onToggleFavorite && (
          <button type="button" className={`icon-button t3-star-btn ${pinned ? 'starred' : ''}`}
            aria-label={favorite ? `Remove ${model.name} from favorites` : `${pinned ? 'Unstar' : 'Star'} ${model.name}`}
            aria-pressed={pinned} onClick={() => void onToggleFavorite({ harness: status.id, modelId: model.id })}>
            <Star size={13} fill={pinned ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>
    );
  }

  function chooseHarnessModel(harness: HarnessKind, model: HarnessModelInfo) {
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
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (needle) list.current?.querySelector<HTMLButtonElement>('.composer-model-option:enabled')?.click();
          }}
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

      <div className="model-browser">
        <div className="account-options" role="group" aria-label="Providers">
          <div className="t3-picker-group-head">Providers</div>
          {onSelectHarnessSelection && externalHarnesses?.filter(item => item.enabled &&
            (item.connected || item.verificationRequired || (item.installed && transientAgentError(item.error)))).map(item => (
            <button type="button" key={item.id} className="account-choice" aria-pressed={!needle && account === item.id}
              disabled={!item.connected} title={item.name} onClick={() => chooseAccount(item.id)}>
              <ProviderIcon driver={item.driver ?? item.id} size={17} />
              <span><strong>{item.name}</strong> <small>{item.connected ? accountSubtitle(item) : item.verificationRequired ? 'Verification required' : 'Interrupted'}</small></span>
              {defaultHarness === item.id && <Pin size={12} aria-label="Default account" />}
            </button>
          ))}
          {apiProviders.map(provider => (
            <button type="button" className="account-choice" key={provider.id} title={provider.name}
              aria-pressed={!needle && !!selectedApi && selectedApi.id === provider.id}
              onClick={() => chooseAccount('locallm', provider.id)}>
              <Cloud size={17} aria-hidden />
              <span><strong>{provider.name}</strong><small>API</small></span>
            </button>
          ))}
          <button type="button" className="account-choice" aria-pressed={!needle && showLocal} onClick={() => chooseAccount('locallm')}>
            <Cpu size={17} aria-hidden />
            <span><strong>Local models</strong><small>On this computer</small></span>
          </button>
        </div>
        <div className="model-catalog">
          {onSelectHarnessSelection && !needle && selectedAccount && (
            <div className="account-current">
              <strong>{selectedAccount.name}</strong>
              {account === defaultHarness && <span className="t3-picker-default-badge">Default</span>}
              {onSetDefaultProvider && account !== defaultHarness && (
                <button
                  type="button"
                  className="secondary t3-compact-btn t3-picker-set-default-btn"
                  aria-label={`Set ${selectedAccount.name} as default`}
                  title="Use as default provider for new chats"
                  disabled={defaultBusy}
                  onClick={() => {
                    const nextModel =
                      activeHarness === selectedAccount.id && activeHarnessModel
                        ? activeHarnessModel
                        : undefined;
                    void handleSetDefault(
                      selectedAccount.id,
                      nextModel ? { modelId: nextModel } : undefined,
                      selectedAccount.name,
                    );
                  }}
                >
                  Set default
                </button>
              )}
              {onConfigureHarnesses && <button type="button" className="icon-button account-rename"
                aria-label={`Rename ${selectedAccount.name}`} title="Rename account"
                onClick={() => { onClose(); onConfigureHarnesses(account); }}>
                <Pencil size={14} />
              </button>}
            </div>
          )}
          {defaultNotice && <p className="t3-picker-status-note" role="status">{defaultNotice}</p>}
          {defaultError && <p className="error t3-picker-status-note" role="alert">{defaultError}</p>}
          <div ref={list} className="composer-model-list" key={JSON.stringify([account, apiId, needle])}>
            {showLocal && libraryError && <p className="error" role="alert">{libraryError}</p>}
            {!needle && !builtIn && !selectedAccount && (
              <p className="t3-picker-empty" role="status">
                {externalHarnesses?.some(item => item.id === account && item.verificationRequired)
                  ? 'Complete Google verification in Settings → Connected agents.'
                  : connected.length || apiProviders.length ? 'Choose another provider or refresh models.' : 'Connect an account in Settings → Connected agents'}
              </p>
            )}
            {catalogs.map(({ status, models, starred }) => (
              <div key={status.id} className="composer-provider-group" role="group" aria-label={status.name}>
                {needle && <div className="t3-picker-group-head">{status.name}</div>}
                {!models.length && <p role="status" className="t3-picker-empty">No models available. Refresh this account in Settings.</p>}
                {starred.length > 0 && <div className="t3-picker-group-head"><Star size={12} />Favorites</div>}
                {starred.map(model => modelRow(status, model, true))}
                {starred.length > 0 && starred.length < models.length && <div className="t3-picker-group-head">More models</div>}
                {models.filter(model => !isFavorited(status.id, model.id)).map(model => modelRow(status, model))}
              </div>
            ))}
            {filteredProviders.map(({ provider: p, models }) => (
              <div key={p.id} className="composer-provider-group">
                <div className="t3-picker-group-head">
                  <span className="composer-provider-title">{p.name}</span>
                </div>
                {models.map(m => {
                  const ready = remoteModelReady(p, m);
                  const selected = activeHarness === 'locallm' && modelSelection?.providerId === p.id && modelSelection.modelId === m.id;
                  const isDefaultModel = defaultHarness === 'locallm' && savedPreferred?.providerId === p.id && savedPreferred?.modelId === m.id;
                  return (
                    <div key={m.id} className="t3-picker-row">
                      <button
                        type="button"
                        className={`composer-model-option t3-picker-option ${selected ? 'selected' : ''}`}
                        aria-pressed={selected}
                        disabled={!ready}
                        title={
                          ready
                            ? undefined
                            : isSubscriptionFormat(p.apiFormat)
                              ? 'Subscription providers are not selectable in this build'
                              : !m.contextLength
                                ? 'Set a context capacity in API providers to use this model'
                                : 'Add an API key in API providers to use this model'
                        }
                        onClick={() => {
                          void onSelectModel?.({ providerId: p.id, modelId: m.id });
                          onClose();
                        }}
                      >
                        <span className="t3-picker-option-main">
                          <strong>
                            <span className="t3-picker-option-name">{m.id}</span>
                            {isDefaultModel && <span className="t3-picker-default-badge">Default</span>}
                          </strong>
                          <small>
                            {m.contextLength
                              ? `${(m.contextLength / 1024).toFixed(0)}k context capacity`
                              : 'Context not configured'}
                          </small>
                        </span>
                        {selected && <Check size={13} aria-hidden />}
                      </button>
                      {onSetDefaultProvider && ready && !isDefaultModel && (
                        <button
                          type="button"
                          className="icon-button t3-default-btn"
                          aria-label={`Set ${m.id} as default`}
                          title={`Use ${p.name} · ${m.id} as default for new chats`}
                          disabled={defaultBusy}
                          onClick={() =>
                            void handleSetDefault(
                              'locallm',
                              { preferredModel: { providerId: p.id, modelId: m.id } },
                              `${p.name} · ${m.id}`,
                            )
                          }
                        >
                          <Pin size={13} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

            {showLocal && (showLocalRuntime || completedLocalModels.length > 0) && (
              <div className="composer-provider-group">
                <div className="t3-picker-group-head">
                  <span className="t3-picker-group-icon" aria-hidden="true">
                    <Cpu size={12} />
                  </span>
                  <span className="composer-provider-title">On this computer</span>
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
                {showLocalRuntime && (() => {
                  const isDefaultLocal = defaultHarness === 'locallm' && !savedPreferred?.providerId;
                  return (
                    <div className="t3-picker-row">
                      <button
                        type="button"
                        aria-label="Local model"
                        aria-pressed={localActive}
                        className={`composer-model-option t3-picker-option ${localActive ? 'selected' : ''}`}
                        onClick={() => {
                          void onSelectModel?.({ providerId: null, modelId: '' });
                          onClose();
                        }}
                      >
                        <span className="t3-picker-option-main">
                          <strong>
                            <span className="t3-picker-option-name">Local model</span>
                            {isDefaultLocal && <span className="t3-picker-default-badge">Default</span>}
                          </strong>
                          <small>llama.cpp local runtime</small>
                        </span>
                        {localActive && (
                          <span className="t3-picker-check" aria-hidden="true">
                            <Check size={13} />
                          </span>
                        )}
                      </button>
                      {onSetDefaultProvider && !isDefaultLocal && (
                        <button
                          type="button"
                          className="icon-button t3-default-btn"
                          aria-label="Set Local model as default"
                          title="Use LM Code · Local model as default for new chats"
                          disabled={defaultBusy}
                          onClick={() =>
                            void handleSetDefault(
                              'locallm',
                              { preferredModel: { providerId: null, modelId: '' } },
                              'LM Code · Local model',
                            )
                          }
                        >
                          <Pin size={13} />
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {needle && !hasAnyMatches && (
              <p className="t3-picker-empty" role="status">
                No models matching “{query.trim()}”
              </p>
            )}
          </div>

        </div>
      </div>
      <div className="composer-model-footer">
        {onConfigureHarnesses && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onConfigureHarnesses(builtIn ? undefined : account);
            }}
          >
            <span>Accounts</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        )}
        {onConfigureApi && <button type="button" onClick={() => { onClose(); onConfigureApi(); }}>API keys <ArrowUpRight size={12} /></button>}
        <button
          type="button"
          onClick={() => {
            onClose();
            onConfigure();
          }}
        >
          <span>On device</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
