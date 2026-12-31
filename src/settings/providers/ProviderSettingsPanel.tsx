import { useEffect, useMemo, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, Cpu, Plus, RefreshCw, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../../lib/api';
import {
  buildUpdatedDefaultConfig,
  formatCheckedAgo,
  formatDriverLabel,
  resolveDefaultProviderSummary,
  snapshotToLegacyState,
} from '../../lib/providerHub';
import type {
  CreateProviderInstanceInput,
  ExternalHarnessConfig,
  HarnessDetectionStatus,
  ModelSelection,
  Project,
  ProviderAuthFlowState,
  ProviderConnection,
  ProviderHubSnapshot,
  ProviderInstanceConfig,
  ProviderInstanceTestResult,
  RegistryAgent,
} from '../../lib/types';
import { mergeAccounts, useProviderHub, type ProviderHub } from '../../hooks/useProviderHub';
import { SettingsScopeBar } from '../SettingsLayout';
import { AddProviderModal } from './AddProviderModal';
import { DefaultProviderControl } from './DefaultProviderControl';
import { ProviderDetailPane } from './ProviderDetailPane';
import { ProviderInstanceList } from './ProviderInstanceList';
import './providers.css';

export function ProviderSettingsPanel({
  projects,
  hub,
  initialAccountId,
  providers,
  preferredModel,
  onSavePreferredModel,
  onChanged,
  onOpenApiProviders,
}: {
  hub?: ProviderHub;
  projects?: Project[];
  activeProjectId?: string | null;
  initialAccountId?: string;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  onSavePreferredModel?: (selection: ModelSelection) => Promise<void>;
  onChanged?: (config: ExternalHarnessConfig, statuses: HarnessDetectionStatus[]) => void;
  onOpenVoice?: () => void;
  onOpenApiProviders?: () => void;
}) {
  const standalone = useProviderHub(!hub);
  const { snapshot, setSnapshot, refresh: refreshAll, loading, error: probeError } = hub ?? standalone;
  const [preferredId, setSelectedInstanceId] = useState<string | null>(initialAccountId ?? null);
  const config = snapshot?.config;
  const selectedInstanceId = config?.instances.find(i => i.id === preferredId)?.id
    ?? config?.instances.find(i => i.id === config.defaultInstanceId)?.id
    ?? config?.instances[0]?.id;
  const [scopeProjectId, setScopeProjectId] = useState<string | null>(null);
  const [authFlows, setAuthFlows] = useState<Record<string, ProviderAuthFlowState>>({});
  const [tests, setTests] = useState<Record<string, ProviderInstanceTestResult>>({});
  const [refreshingModelsId, setRefreshingModelsId] = useState('');
  const [testingId, setTestingId] = useState('');
  const [authBusyId, setAuthBusyId] = useState('');
  const [saving, setSaving] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    if (!snapshot || !changed.current) return;
    const { config, statuses } = snapshotToLegacyState(snapshot);
    changed.current?.(config, statuses);
  }, [snapshot]);

  function applySnapshot(next: ProviderHubSnapshot, preferredSelection?: string) {
    setSnapshot(previous => mergeAccounts({ ...next, statuses: previous?.statuses ?? [] }, next.statuses));
    if (preferredSelection) setSelectedInstanceId(preferredSelection);
  }

  function rememberFlow(flow: ProviderAuthFlowState) {
    setAuthFlows(current => {
      const prior = current[flow.instanceId];
      // A start/submit command can resolve after its newer event has arrived.
      if (prior?.updatedAt > flow.updatedAt) return current;
      if (prior?.flowId === flow.flowId && prior.updatedAt === flow.updatedAt) {
        if (flow.phase === 'starting' || ['succeeded', 'failed', 'cancelled'].includes(prior.phase)) return current;
      }
      return { ...current, [flow.instanceId]: flow };
    });
  }

  // Return to an in-progress sign-in after navigating away from Settings.
  useEffect(() => {
    if (!nativeAvailable || !selectedInstanceId || typeof api.getProviderAuthState !== 'function') return;
    let active = true;
    void api.getProviderAuthState(selectedInstanceId).then(flow => {
      if (active && ['starting', 'waiting', 'verifying'].includes(flow.phase)) rememberFlow(flow);
    }).catch(() => {});
    return () => { active = false; };
  }, [selectedInstanceId]);

  // Subscribe to live in-app CLI authorization events and auto-refresh on completion.
  useEffect(() => {
    if (!nativeAvailable || typeof api.onProviderAuth !== 'function') return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void api
      .onProviderAuth(flow => {
        if (!active) return;
        rememberFlow(flow);
        if (flow.phase === 'succeeded') {
          setNotice(flow.message || 'Authorized provider. Refreshing live models…');
          void refreshSingleInstance(flow.instanceId);
        }
      })
      .then(fn => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  async function refreshSingleInstance(instanceId: string) {
    if (!nativeAvailable || typeof api.probeProviderInstance !== 'function') return;
    setError('');
    setRefreshingModelsId(instanceId);
    try {
      const probed = await api.probeProviderInstance(instanceId);
      setTests(current => {
        const next = { ...current };
        delete next[instanceId];
        return next;
      });
      setSnapshot(current => {
        if (!current?.config.instances.some(i => i.id === instanceId)) return current;
        return mergeAccounts({ ...current, checkedAt: probed.checkedAt || Date.now() }, [probed]);
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRefreshingModelsId('');
    }
  }

  async function handleToggleEnabled(instance: ProviderInstanceConfig, nextEnabled: boolean) {
    if (!snapshot || !nativeAvailable) return;
    setSaving(true);
    setError('');
    try {
      if (scopeProjectId && typeof api.setProjectProviderOverride === 'function') {
        const nextCfg = await api.setProjectProviderOverride(
          scopeProjectId,
          instance.id,
          nextEnabled,
        );
        applySnapshot({ ...snapshot, config: nextCfg });
        if (nextEnabled) await refreshSingleInstance(instance.id);
      } else if (typeof api.upsertProviderInstance === 'function') {
        const nextSnap = await api.upsertProviderInstance({
          ...instance,
          enabled: nextEnabled,
        });
        applySnapshot(nextSnap, instance.id);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveInstance(nextInstance: ProviderInstanceConfig, successNotice?: string) {
    if (!snapshot || !nativeAvailable || typeof api.upsertProviderInstance !== 'function') return false;
    setSaving(true);
    setError('');
    try {
      // The pane shows effective project access, while edits retain global access.
      const globalInstance = snapshot.config.instances.find(i => i.id === nextInstance.id);
      if (!globalInstance) throw new Error('This account is no longer available.');
      const updated = { ...nextInstance, enabled: globalInstance.enabled };
      if (snapshot.config.instances.some(i => i.id !== updated.id &&
        i.displayName.trim().toLowerCase() === updated.displayName.trim().toLowerCase())) {
        throw new Error('An account already uses this name. Choose a different name.');
      }
      // Changing a label does not change the executable or authenticated identity.
      if (JSON.stringify({ ...globalInstance, displayName: updated.displayName }) === JSON.stringify(updated)) {
        const config = await api.saveProviderHubConfig({
          ...snapshot.config, instances: snapshot.config.instances.map(i => i.id === updated.id ? updated : i),
        });
        setSnapshot(current => current && mergeAccounts({ ...current, config }, []));
      } else {
        applySnapshot(await api.upsertProviderInstance(updated), updated.id);
      }
      if (successNotice) setNotice(successNotice);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSetDefault(instanceId: string, label?: string) {
    if (!snapshot || !nativeAvailable || typeof api.saveProviderHubConfig !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const targetInstance = snapshot.config.instances.find(i => i.id === instanceId);
      const resolvedLabel =
        label ??
        (instanceId === 'lmcode'
          ? 'LM Code'
          : targetInstance?.displayName.trim() ||
            formatDriverLabel(targetInstance?.driver ?? instanceId));
      const prevStatus = snapshot.statuses.find(s => s.instanceId === instanceId);
      const savedCfg = await api.saveProviderHubConfig(
        buildUpdatedDefaultConfig(snapshot.config, snapshot.statuses, instanceId),
      );
      const nextSnap: ProviderHubSnapshot = {
        ...snapshot,
        config: savedCfg,
        statuses: snapshot.statuses.map(s => ({
          ...s,
          isDefault: s.instanceId === instanceId,
          enabled: s.instanceId === instanceId ? true : s.enabled,
        })),
      };
      applySnapshot(nextSnap, instanceId === 'lmcode' ? undefined : instanceId);
      setNotice(`Default provider set to ${resolvedLabel}.`);
      if (instanceId !== 'lmcode' && (!prevStatus?.enabled || prevStatus.models.length === 0)) {
        void refreshSingleInstance(instanceId);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSetDefaultExternalModel(instanceId: string, modelId: string) {
    if (!snapshot || !nativeAvailable || typeof api.saveProviderHubConfig !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const savedCfg = await api.saveProviderHubConfig(
        buildUpdatedDefaultConfig(snapshot.config, snapshot.statuses, instanceId, modelId),
      );
      const nextSnap: ProviderHubSnapshot = {
        ...snapshot,
        config: savedCfg,
      };
      applySnapshot(nextSnap, instanceId);
      setNotice(modelId ? `Default model set to ${modelId}.` : 'Default model reset to provider default.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSetDefaultBuiltInModel(selection: ModelSelection) {
    if (!nativeAvailable) return;
    setSaving(true);
    setError('');
    try {
      if (onSavePreferredModel) {
        await onSavePreferredModel(selection);
      } else if (typeof api.savePreferredModel === 'function') {
        await api.savePreferredModel(selection);
      }
      setNotice(
        selection.providerId
          ? `Default model set to ${selection.modelId}.`
          : 'Choose an API model.',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleFavorite(instanceId: string, modelId: string) {
    if (!snapshot || !nativeAvailable || typeof api.saveProviderHubConfig !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const exists = snapshot.config.favorites.some(
        f => f.instanceId === instanceId && f.modelId === modelId,
      );
      const nextFavorites = exists
        ? snapshot.config.favorites.filter(
            f => !(f.instanceId === instanceId && f.modelId === modelId),
          )
        : [...snapshot.config.favorites, { instanceId, modelId }];
      const savedCfg = await api.saveProviderHubConfig({
        ...snapshot.config,
        favorites: nextFavorites,
      });
      applySnapshot({ ...snapshot, config: savedCfg }, instanceId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  function handleInstalled(next: ProviderHubSnapshot, agent: RegistryAgent, updated?: string) {
    const known = new Set(snapshot?.config.instances.map(i => i.id) ?? []);
    const account = next.config.instances.find(i => updated ? i.id === updated : !known.has(i.id));
    const state = next.statuses.find(s => s.instanceId === account?.id);
    applySnapshot(next, account?.id);
    setAddModalOpen(false);
    const label = account?.displayName ?? agent.name;
    setNotice(updated ? `${label} now uses version ${agent.version}.`
      : state?.auth.status === 'unauthenticated' ? `Added ${label}. Choose how to sign in below.` : `Added ${label}.`);
  }

  async function handleCreateInstance(input: CreateProviderInstanceInput) {
    if (!nativeAvailable || typeof api.createProviderInstance !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const beforeIds = new Set(snapshot?.config.instances.map(i => i.id) ?? []);
      const nextSnap = await api.createProviderInstance(input);
      const created = nextSnap.config.instances.find(i => !beforeIds.has(i.id));
      const createdStatus = created
        ? nextSnap.statuses.find(s => s.instanceId === created.id)
        : undefined;
      applySnapshot(nextSnap, created?.id);
      setAddModalOpen(false);
      const label = created?.displayName ?? input.displayName;
      setNotice(
        createdStatus && createdStatus.installed && createdStatus.auth.status !== 'authenticated'
          ? `Added ${label}. Click Authorize to sign in with this account.`
          : `Added ${label}.`,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveInstance(instanceId: string, displayName: string) {
    if (!nativeAvailable || typeof api.removeProviderInstance !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const nextSnap = await api.removeProviderInstance(instanceId);
      applySnapshot(nextSnap);
      setNotice(`Removed account “${displayName}”.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function runAuth(instanceId: string, action: (id: string) => Promise<ProviderAuthFlowState>) {
    if (!nativeAvailable) return;
    setAuthBusyId(instanceId);
    setError('');
    setNotice('');
    try {
      rememberFlow(await action(instanceId));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAuthBusyId(current => current === instanceId ? '' : current);
    }
  }

  async function handleLogout(instanceId: string) {
    if (!nativeAvailable || typeof api.logoutProviderInstance !== 'function') return;
    setAuthBusyId(instanceId);
    setError('');
    try {
      const nextStatus = await api.logoutProviderInstance(instanceId);
      setSnapshot(current => {
        if (!current) return current;
        return mergeAccounts(current, [nextStatus]);
      });
      setAuthFlows(current => {
        const next = { ...current };
        delete next[instanceId];
        return next;
      });
      if (nextStatus.auth.status === 'authenticated') {
        setError('The CLI still reports a connected account. Check its sign-in settings.');
      } else {
        setNotice('Signed out.');
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAuthBusyId('');
    }
  }

  async function handleTest(instanceId: string) {
    if (!nativeAvailable || typeof api.testProviderInstance !== 'function') return;
    setTestingId(instanceId);
    setError('');
    try {
      const result = await api.testProviderInstance(instanceId);
      const { status, ...summary } = result;
      if (status) setSnapshot(current => current && mergeAccounts(current, [status]));
      setTests(current => ({ ...current, [instanceId]: summary }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTestingId('');
    }
  }

  function handleOpenAuthUrl(url: string) {
    if (!/^https:\/\//i.test(url)) { setError('Sign-in requires an HTTPS address.'); return; }
    void openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }

  const drivers = snapshot?.drivers ?? [];
  const statuses = snapshot?.statuses ?? [];
  const account = config?.instances.find(i => i.id === selectedInstanceId);
  const projectAccess = scopeProjectId && account
    ? config?.projectOverrides?.[scopeProjectId]?.[account.id] : undefined;
  const selectedInstance = useMemo(
    () => account && projectAccess !== undefined ? { ...account, enabled: projectAccess } : account,
    [account, projectAccess],
  );
  const selectedStatus = selectedInstance
    ? statuses.find(s => s.instanceId === selectedInstance.id)
    : undefined;
  const selectedDriver = selectedInstance
    ? drivers.find(d => d.kind === selectedInstance.driver)
    : undefined;
  const isNativeDefault = !config || config.defaultInstanceId === 'lmcode';

  return (
    <div className="settings-page ph-page">
      <div className="ph-header-bar">
        <div className="ph-header-title-group">
          <h1>Connected agents</h1>
          <p>Each agent uses its own CLI, sign-in and permissions.</p>
        </div>

        <button
          type="button"
          className="ph-refresh-btn"
          aria-label="Refresh provider status"
          disabled={!nativeAvailable || loading || saving}
          onClick={() => void refreshAll()}
        >
          <RefreshCw size={13} className={loading ? 't3-spin' : ''} />
          <span>{loading ? 'Checking…' : formatCheckedAgo(snapshot?.checkedAt)}</span>
        </button>
        <button
          type="button"
          className="secondary t3-compact-btn"
          aria-label="Add account"
          title="Add an account of an agent such as Claude, ChatGPT or Cursor"
          disabled={!nativeAvailable || saving || drivers.length === 0}
          onClick={() => setAddModalOpen(true)}
        >
          <Plus size={14} /> Add account
        </button>
      </div>

      {projects && projects.length > 0 && (
        <SettingsScopeBar
          projects={projects}
          selectedProjectId={scopeProjectId}
          onSelectProjectId={setScopeProjectId}
        />
      )}
      {notice && (
        <div className="t3-inline-status" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss notice"
            onClick={() => setNotice('')}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {(error || probeError) && (
        <p className="error-banner" role="alert">
          {error || probeError}
        </p>
      )}

      {config ? (
        <>
          <DefaultProviderControl
            variant="banner"
            config={config}
            statuses={statuses}
            providers={providers}
            preferredModel={preferredModel}
            busy={saving}
            nativeAvailable={nativeAvailable}
            onSelectDefaultProvider={id => handleSetDefault(id)}
            onSelectDefaultExternalModel={handleSetDefaultExternalModel}
            onSelectDefaultBuiltInModel={
              onSavePreferredModel ? handleSetDefaultBuiltInModel : undefined
            }
          />
          <div className="ph-master-detail">
          <ProviderInstanceList
            config={config}
            statuses={statuses}
            selectedInstanceId={selectedInstance?.id ?? null}
            scopeProjectId={scopeProjectId}
            busy={saving || !nativeAvailable}
            onSelect={setSelectedInstanceId}
            onToggleEnabled={(inst, enabled) => void handleToggleEnabled(inst, enabled)}
          />

          {selectedInstance ? (
            <ProviderDetailPane
              key={selectedInstance.id}
              editingName={initialAccountId === selectedInstance.id}
              instance={selectedInstance}
              driver={selectedDriver}
              status={!selectedInstance.enabled && selectedStatus ? { ...selectedStatus, models: [] } : selectedStatus}
              authFlow={authFlows[selectedInstance.id]}
              testResult={tests[selectedInstance.id]}
              favorites={config.favorites}
              isDefault={config.defaultInstanceId === selectedInstance.id}
              canRemove={config.instances.length > 1}
              nativeAvailable={nativeAvailable}
              saving={saving}
              refreshingModels={refreshingModelsId === selectedInstance.id}
              testing={testingId === selectedInstance.id}
              authBusy={authBusyId === selectedInstance.id}
              onSaveInstance={handleSaveInstance}
              onSetDefault={() =>
                void handleSetDefault(selectedInstance.id, selectedInstance.displayName)
              }
              onRemoveInstance={() =>
                void handleRemoveInstance(selectedInstance.id, selectedInstance.displayName)
              }
              onRefreshModels={() => void refreshSingleInstance(selectedInstance.id)}
              onToggleFavorite={modelId => void handleToggleFavorite(selectedInstance.id, modelId)}
              onAuthorize={() => void runAuth(selectedInstance.id, api.startProviderAuth)}
              onOpenTerminalAuth={() => void runAuth(selectedInstance.id, api.openProviderAuthTerminal)}
              onSubmitAuthInput={input => runAuth(selectedInstance.id, id => api.submitProviderAuthInput(id, input))}
              onCancelAuth={() => void runAuth(selectedInstance.id, api.cancelProviderAuth)}
              onLogout={() => void handleLogout(selectedInstance.id)}
              onTest={() => void handleTest(selectedInstance.id)}
              onOpenUrl={handleOpenAuthUrl}
            />
          ) : (
            <div className="ph-detail-pane">
              <p className="ph-field-desc">Select a provider or click Add account to connect one.</p>
            </div>
          )}
        </div>
        </>
      ) : (
        <div className="ph-empty-models" role="status">
          {loading ? 'Loading accounts…' : nativeAvailable ? 'Refresh to load your accounts.' : 'Open the LM Code desktop app to connect accounts.'}
        </div>
      )}

      <section className="preference-section" aria-labelledby="native-runtime-heading">
        <div className="preference-section-heading">
          <h2 id="native-runtime-heading">Built-in tools</h2>
          <p>Choose a default API model for new threads.</p>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title ph-inline-title">
                <Cpu size={14} aria-hidden="true" />
                LM Code
              </span>
              <span className="preference-desc">
                {isNativeDefault
                  ? `Currently active as the default chat and voice provider (${resolveDefaultProviderSummary({ config: { defaultInstanceId: 'lmcode', instances: [], projectOverrides: {}, favorites: [] }, providers, preferredModel }).modelLabel}).`
                  : 'Connect an API provider to use the built-in tools.'}
              </span>
            </div>
            <div className="t3-row-actions">
              {isNativeDefault ? (
                <span className="t3-pill active">
                  <Check size={12} /> Default
                </span>
              ) : (
                <button
                  type="button"
                  className="secondary t3-compact-btn"
                  disabled={saving}
                  onClick={() => void handleSetDefault('lmcode', 'LM Code Native')}
                >
                  Use built-in tools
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
            </div>
          </div>
        </div>
      </section>

      {addModalOpen && drivers.length > 0 && (
        <AddProviderModal
          drivers={drivers}
          busy={saving}
          onClose={() => setAddModalOpen(false)}
          onCreate={handleCreateInstance}
          onInstalled={handleInstalled}
        />
      )}
    </div>
  );
}
