import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, Pencil, Pin, RefreshCw, Search, Star, X } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { isSubscriptionFormat, remoteModelReady } from '../lib/providers';
import {
  COMPACT_EFFORT_LABELS,
  EFFORT_LABELS as PROVIDER_EFFORT_LABELS,
  accountSubtitle,
  computeAccountBadges,
  formatCompactModelName,
  formatInstanceDisplayName,
  resolveApiProviderBrand,
  resolveModelInfo,
  transientAgentError,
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
  effortDisabled,
  preferredModel,
  onSelectHarnessSelection,
  onSetDefaultProvider,
  onToggleFavorite,
  onRefreshHarnesses,
  refreshingHarnesses,
  providers,
  libraryError,
  onSelectModel,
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
  effortDisabled?: boolean;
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
  onConfigure?: () => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const thinkingListRef = useRef<HTMLDivElement>(null);
  const quickSelectRef = useRef(false);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();

  const [view, setView] = useState<'account' | 'favorites'>('account');
  const [account, setAccount] = useState(initialAccount ?? activeHarness);
  const [apiId, setApiId] = useState(modelSelection?.providerId ?? null);
  const [defaultBusy, setDefaultBusy] = useState(false);
  const [defaultNotice, setDefaultNotice] = useState('');
  const [defaultError, setDefaultError] = useState('');

  function chooseAccount(id: string, providerId: string | null = null) {
    setView('account');
    setApiId(providerId);
    setAccount(id);
    setQuery('');
    setDefaultNotice('');
    setDefaultError('');
  }

  function chooseFavorites() {
    setView('favorites');
    setQuery('');
    setDefaultNotice('');
    setDefaultError('');
  }

  const railHarnesses = useMemo(
    () =>
      (externalHarnesses ?? []).filter(
        item =>
          item.enabled &&
          (item.connected || item.verificationRequired || (item.installed && transientAgentError(item.error))),
      ),
    [externalHarnesses],
  );

  const badgeMap = useMemo(() => computeAccountBadges(railHarnesses), [railHarnesses]);

  const connected = useMemo(
    () => (externalHarnesses ?? []).filter(status => status.connected && status.enabled),
    [externalHarnesses],
  );
  const selectedAccount = connected.find(item => item.id === account);
  const builtIn = account === 'lmcode';
  const defaultHarness = externalHarnessConfig?.defaultHarness || 'lmcode';
  const savedPreferred = preferredModel ?? modelSelection;
  const favorites = externalHarnessConfig?.favorites ?? [];
  const isFavorited = (harness: HarnessKind, modelId: string) =>
    favorites.some(f => f.harness === harness && f.modelId === modelId);
  const configuredDefaultModel = (id: string) =>
    externalHarnessConfig?.connectors[id]?.model ||
    resolveActiveModelInfo(externalHarnesses, id, null)?.id ||
    '';

  const favoriteEntries = useMemo(() => {
    const entries: { status: HarnessDetectionStatus; model: HarnessModelInfo }[] = [];
    for (const fav of favorites) {
      const status = connected.find(s => s.id === fav.harness);
      if (!status) continue;
      const model = status.models.find(m => !m.hidden && !m.isCustom && m.id === fav.modelId);
      if (!model) continue;
      entries.push({ status, model });
    }
    return entries;
  }, [connected, favorites]);

  const activeModelInfo =
    view === 'account' && account === activeHarness
      ? resolveActiveModelInfo(externalHarnesses, activeHarness, activeHarnessModel)
      : view === 'favorites' &&
          favoriteEntries.some(
            entry =>
              entry.status.id === activeHarness &&
              entry.model.id ===
                (activeHarnessModel || resolveActiveModelInfo(externalHarnesses, activeHarness, null)?.id),
          )
        ? resolveActiveModelInfo(externalHarnesses, activeHarness, activeHarnessModel)
        : undefined;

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
    if (!needle && (view !== 'account' || status.id !== account)) return [];
    const models = status.models.filter(model => {
      const text = [model.name, model.id, model.description, status.name, status.driver].join(' ').toLowerCase();
      return !model.hidden && !model.isCustom && words.every(word => text.includes(word));
    });
    if (needle && !models.length) return [];
    return [{ status, models, starred: models.filter(model => isFavorited(status.id, model.id)) }];
  });

  const apiProviders = (providers ?? []).filter(
    p => p.verified && !isSubscriptionFormat(p.apiFormat) && p.models.length,
  );
  const selectedApi = view === 'account' && builtIn && apiProviders.find(p => p.id === apiId);

  const filteredProviders = apiProviders
    .filter(p => needle || (selectedApi && selectedApi.id === p.id))
    .map(provider => ({
      provider,
      models: provider.models.filter(m =>
        words.every(word => (provider.name + ' ' + m.id).toLowerCase().includes(word)),
      ),
    }))
    .filter(group => group.models.length > 0);

  const hasAnyMatches = catalogs.length || filteredProviders.length;
  const showThinkingPane = Boolean(!needle && onSelectHarnessSelection && activeModelInfo?.supportedEfforts.length);

  // Ctrl+1..Ctrl+9 quick-select for visible models in the open picker
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key < '1' || event.key > '9') return;
      const index = Number(event.key) - 1;
      const options = list.current?.querySelectorAll<HTMLButtonElement>('.composer-model-option:enabled');
      const target = options?.[index];
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      quickSelectRef.current = true;
      try {
        target.click();
      } finally {
        quickSelectRef.current = false;
      }
    }
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, []);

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
    const keepOpenForEffort =
      !needle && !quickSelectRef.current && model.supportedEfforts.length > 0;
    if (!keepOpenForEffort) {
      onClose();
    }
  }

  let shortcutCounter = 0;
  function nextShortcutLabel(): string | null {
    shortcutCounter += 1;
    return shortcutCounter <= 9 ? `Ctrl+${shortcutCounter}` : null;
  }

  function modelRow(status: HarnessDetectionStatus, model: HarnessModelInfo, favorite = false) {
    const selected =
      activeHarness === status.id &&
      (activeHarnessModel || resolveActiveModelInfo(externalHarnesses, status.id, null)?.id) === model.id;
    const isDefaultModel = status.id === defaultHarness && configuredDefaultModel(status.id) === model.id;
    const pinned = isFavorited(status.id, model.id);
    const kbd = nextShortcutLabel();
    const tooltip = [status.name, model.name, model.description].filter(Boolean).join(' · ');

    return (
      <div
        key={JSON.stringify([status.id, model.id, favorite ? 'fav' : 'all'])}
        className={`t3-picker-row mp-row${selected ? ' is-selected' : ''}`}
      >
        <button
          type="button"
          className={`composer-model-option t3-picker-option mp-option${selected ? ' selected' : ''}`}
          aria-pressed={selected}
          title={tooltip}
          onClick={() => chooseHarnessModel(status.id, model)}
        >
          <span className="mp-option-icon" aria-hidden="true">
            <ProviderIcon
              driver={status.driver ?? status.id}
              size={18}
              badge={badgeMap.get(status.id)}
            />
          </span>
          <span className="mp-option-name">{model.name}</span>
          {isDefaultModel && <span className="t3-picker-default-badge mp-default-badge">Default</span>}
          {selected && <Check size={14} className="mp-option-check" aria-hidden="true" />}
        </button>

        <div className="mp-row-actions">
          {onSetDefaultProvider && !isDefaultModel && (
            <button
              type="button"
              className="icon-button t3-default-btn mp-action-btn"
              aria-label={`Set ${model.name} as default`}
              title={`Use ${status.name} · ${model.name} as default for new chats`}
              disabled={defaultBusy}
              onClick={() =>
                void handleSetDefault(status.id, { modelId: model.id }, `${status.name} · ${model.name}`)
              }
            >
              <Pin size={12} />
            </button>
          )}
          {onToggleFavorite && (
            <button
              type="button"
              className={`icon-button t3-star-btn mp-action-btn${pinned ? ' starred' : ''}`}
              aria-label={
                favorite
                  ? `Remove ${model.name} from favorites`
                  : `${pinned ? 'Unstar' : 'Star'} ${model.name}`
              }
              aria-pressed={pinned}
              onClick={() => void onToggleFavorite({ harness: status.id, modelId: model.id })}
            >
              <Star size={13} fill={pinned ? 'currentColor' : 'none'} />
            </button>
          )}
          {kbd && (
            <kbd className="mp-kbd" aria-hidden="true">
              {kbd}
            </kbd>
          )}
        </div>
      </div>
    );
  }

  function handleThinkingKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const options = thinkingListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled');
    if (!options || options.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      options[(index + 1) % options.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      options[(index - 1 + options.length) % options.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      options[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      options[options.length - 1]?.focus();
    }
  }

  const showFooter = Boolean(onConfigureHarnesses || onConfigureApi || onConfigure);
  const currentEffortValue = activeModelInfo
    ? activeHarnessEffort || activeModelInfo.defaultEffort || ''
    : '';

  return (
    <div className={`t3-model-picker-content mp-shell${showThinkingPane ? ' has-thinking' : ''}`}>
      <div className="mp-rail" role="group" aria-label="Providers">
        <button
          type="button"
          className="mp-rail-btn mp-rail-fav"
          aria-label="Favorites"
          title="Favorites"
          aria-pressed={!needle && view === 'favorites'}
          onClick={chooseFavorites}
        >
          <Star size={18} fill="currentColor" aria-hidden="true" />
        </button>

        <div className="mp-rail-divider" aria-hidden="true" />

        <div className="mp-rail-list">
          {onSelectHarnessSelection &&
            railHarnesses.map(item => {
              const statusNote = item.connected
                ? accountSubtitle(item)
                : item.verificationRequired
                  ? 'Verification required'
                  : 'Interrupted';
              const accessibleLabel = item.connected ? item.name : `${item.name} ${statusNote}`;
              const isActive = !needle && view === 'account' && account === item.id;
              return (
                <button
                  type="button"
                  key={item.id}
                  className={`mp-rail-btn account-choice${!item.connected ? ' is-unavailable' : ''}`}
                  aria-label={accessibleLabel}
                  aria-pressed={isActive}
                  disabled={!item.connected}
                  title={`${item.name} · ${statusNote}`}
                  onClick={() => chooseAccount(item.id)}
                >
                  <ProviderIcon
                    driver={item.driver ?? item.id}
                    size={20}
                    badge={badgeMap.get(item.id)}
                  />
                </button>
              );
            })}

          {apiProviders.map(provider => {
            const isActive = !needle && view === 'account' && !!selectedApi && selectedApi.id === provider.id;
            return (
              <button
                type="button"
                key={provider.id}
                className="mp-rail-btn account-choice"
                aria-label={provider.name}
                aria-pressed={isActive}
                title={`${provider.name} · API`}
                onClick={() => chooseAccount('lmcode', provider.id)}
              >
                <ProviderIcon driver={resolveApiProviderBrand(provider)} size={19} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="mp-main">
        <div className="mp-columns">
          <div className="mp-catalog model-catalog">
            <div className="mp-search t3-picker-search">
              <Search size={15} className="mp-search-icon" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search models or providers"
                placeholder="Search models..."
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (needle) {
                    list.current?.querySelector<HTMLButtonElement>('.composer-model-option:enabled')?.click();
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="icon-button mp-search-btn"
                  aria-label="Clear model search"
                  onClick={() => setQuery('')}
                >
                  <X size={13} />
                </button>
              )}
              {onRefreshHarnesses && (
                <button
                  type="button"
                  className="icon-button mp-search-btn"
                  aria-label="Refresh provider models"
                  title="Refresh models"
                  disabled={refreshingHarnesses}
                  onClick={() => void onRefreshHarnesses()}
                >
                  <RefreshCw size={13} className={refreshingHarnesses ? 't3-spin' : ''} />
                </button>
              )}
            </div>

            {onSelectHarnessSelection && !needle && view === 'account' && selectedAccount && (() => {
              const rawSub = accountSubtitle(selectedAccount);
              const firstWord = selectedAccount.name.trim().split(/\s+/)[0] ?? '';
              const cleanedSub =
                firstWord && rawSub.toLowerCase().startsWith(`${firstWord.toLowerCase()} · `)
                  ? rawSub.slice(firstWord.length + 3)
                  : rawSub;
              return (
              <div className="mp-account-bar account-current">
                <div className="mp-account-identity">
                  <strong>{selectedAccount.name}</strong>
                  {cleanedSub && cleanedSub !== selectedAccount.name && (
                    <small>{cleanedSub}</small>
                  )}
                </div>
                {account === defaultHarness && (
                  <span className="t3-picker-default-badge mp-default-badge">Default</span>
                )}
                {onSetDefaultProvider && account !== defaultHarness && (
                  <button
                    type="button"
                    className="mp-account-action"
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
                {onConfigureHarnesses && (
                  <button
                    type="button"
                    className="icon-button mp-account-rename account-rename"
                    aria-label={`Rename ${selectedAccount.name}`}
                    title="Rename account"
                    onClick={() => {
                      onClose();
                      onConfigureHarnesses(account);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                )}
              </div>
              );
            })()}

            {defaultNotice && (
              <p className="t3-picker-status-note" role="status">
                {defaultNotice}
              </p>
            )}
            {defaultError && (
              <p className="error t3-picker-status-note" role="alert">
                {defaultError}
              </p>
            )}

            <div
              ref={list}
              className="composer-model-list mp-list"
              key={JSON.stringify([view, account, apiId, needle])}
            >
              {builtIn && !selectedApi && libraryError && (
                <p className="error" role="alert">
                  {libraryError}
                </p>
              )}

              {!needle && view === 'favorites' && (
                <div className="composer-provider-group" role="group" aria-label="Favorite models">
                  {favoriteEntries.length > 0 ? (
                    favoriteEntries.map(({ status, model }) => modelRow(status, model, true))
                  ) : (
                    <p className="t3-picker-empty" role="status">
                      No favorite models yet. Star any model to pin it here.
                    </p>
                  )}
                </div>
              )}

              {!needle && view === 'account' && !builtIn && !selectedAccount && (
                <p className="t3-picker-empty" role="status">
                  {externalHarnesses?.some(item => item.id === account && item.verificationRequired)
                    ? 'Complete Google verification in Settings → Connected agents.'
                    : connected.length || apiProviders.length
                      ? 'Choose another provider or refresh models.'
                      : 'Connect an account in Settings → Connected agents'}
                </p>
              )}

              {catalogs.map(({ status, models, starred }) => (
                <div
                  key={status.id}
                  className="composer-provider-group"
                  role="group"
                  aria-label={status.name}
                >
                  {needle && <div className="mp-group-head">{status.name}</div>}
                  {!models.length && (
                    <p role="status" className="t3-picker-empty">
                      No models available. Refresh this account in Settings.
                    </p>
                  )}
                  {starred.length > 0 && (
                    <div className="mp-group-head">
                      <Star size={11} aria-hidden="true" />
                      Favorites
                    </div>
                  )}
                  {starred.map(model => modelRow(status, model, true))}
                  {starred.length > 0 && starred.length < models.length && (
                    <div className="mp-group-head">More models</div>
                  )}
                  {models
                    .filter(model => !isFavorited(status.id, model.id))
                    .map(model => modelRow(status, model))}
                </div>
              ))}

              {filteredProviders.map(({ provider: p, models }) => {
                const brand = resolveApiProviderBrand(p);
                return (
                  <div key={p.id} className="composer-provider-group" role="group" aria-label={p.name}>
                    <div className="mp-group-head">{p.name}</div>
                    {models.map(m => {
                      const ready = remoteModelReady(p, m);
                      const selected =
                        activeHarness === 'lmcode' &&
                        modelSelection?.providerId === p.id &&
                        modelSelection.modelId === m.id;
                      const isDefaultModel =
                        defaultHarness === 'lmcode' &&
                        savedPreferred?.providerId === p.id &&
                        savedPreferred?.modelId === m.id;
                      const kbd = ready ? nextShortcutLabel() : null;
                      return (
                        <div
                          key={m.id}
                          className={`t3-picker-row mp-row${selected ? ' is-selected' : ''}`}
                        >
                          <button
                            type="button"
                            className={`composer-model-option t3-picker-option mp-option${selected ? ' selected' : ''}`}
                            aria-pressed={selected}
                            disabled={!ready}
                            title={
                              ready
                                ? `${p.name} · ${m.id}${m.contextLength ? ` · ${(m.contextLength / 1024).toFixed(0)}k context` : ''}`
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
                            <span className="mp-option-icon" aria-hidden="true">
                              <ProviderIcon driver={brand} size={18} />
                            </span>
                            <span className="mp-option-name">{m.id}</span>
                            {isDefaultModel && (
                              <span className="t3-picker-default-badge mp-default-badge">Default</span>
                            )}
                            {selected && <Check size={14} className="mp-option-check" aria-hidden="true" />}
                          </button>

                          <div className="mp-row-actions">
                            {onSetDefaultProvider && ready && !isDefaultModel && (
                              <button
                                type="button"
                                className="icon-button t3-default-btn mp-action-btn"
                                aria-label={`Set ${m.id} as default`}
                                title={`Use ${p.name} · ${m.id} as default for new chats`}
                                disabled={defaultBusy}
                                onClick={() =>
                                  void handleSetDefault(
                                    'lmcode',
                                    { preferredModel: { providerId: p.id, modelId: m.id } },
                                    `${p.name} · ${m.id}`,
                                  )
                                }
                              >
                                <Pin size={12} />
                              </button>
                            )}
                            {kbd && (
                              <kbd className="mp-kbd" aria-hidden="true">
                                {kbd}
                              </kbd>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {needle && !hasAnyMatches && (
                <p className="t3-picker-empty" role="status">
                  No models matching “{query.trim()}”
                </p>
              )}
            </div>
          </div>

          {showThinkingPane && activeModelInfo && (
            <div className="mp-thinking-pane">
              <div className="mp-thinking-head">
                <span className="mp-thinking-title">
                  Thinking
                  <br />
                  Level
                </span>
                <span className="mp-thinking-model" title={activeModelInfo.name}>
                  {formatCompactModelName(activeModelInfo.name)}
                </span>
              </div>
              <div
                ref={thinkingListRef}
                className="mp-thinking-list"
                role="listbox"
                aria-label="Thinking level"
              >
                {activeModelInfo.supportedEfforts.map((level, index) => {
                  const selected = level === currentEffortValue;
                  const label = COMPACT_EFFORT_LABELS[level] ?? EFFORT_LABELS[level] ?? level;
                  return (
                    <button
                      key={level}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={effortDisabled}
                      className={`mp-thinking-option${selected ? ' is-selected' : ''}`}
                      onClick={() => {
                        void onSelectHarnessSelection?.({
                          harness: activeHarness,
                          model: activeModelInfo.id,
                          reasoningEffort: level as HarnessReasoningEffort,
                        });
                      }}
                      onKeyDown={event => handleThinkingKeyDown(event, index)}
                    >
                      <span>{label}</span>
                      {selected && <Check size={14} className="mp-thinking-check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {showFooter && (
          <div className="composer-model-footer mp-footer">
            {onConfigureHarnesses && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onConfigureHarnesses(builtIn ? undefined : account);
                }}
              >
                <span>Accounts</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            )}
            {onConfigureApi && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onConfigureApi();
                }}
              >
                <span>API keys</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
