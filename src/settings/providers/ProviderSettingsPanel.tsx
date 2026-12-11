import { useEffect, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, Cpu, Plus, RefreshCw, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../../lib/api';
import { formatCheckedAgo, snapshotToLegacyState } from '../../lib/providerHub';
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
} from '../../lib/types';
import { Providers } from '../../components/Providers';
import { SettingsScopeBar } from '../SettingsLayout';
import { AddProviderModal } from './AddProviderModal';
import { ProviderDetailPane } from './ProviderDetailPane';
import { ProviderInstanceList } from './ProviderInstanceList';
import './providers.css';

export function ProviderSettingsPanel({
  projects,
  activeProjectId,
  onChanged,
  onOpenModels,
  apiProviders,
  modelSelection,
  apiBusy,
  onSaveModelSelection,
  onRefreshApiProviders,
}: {
  projects?: Project[];
  activeProjectId?: string | null;
  onChanged?: (config: ExternalHarnessConfig, statuses: HarnessDetectionStatus[]) => void;
  onOpenVoice?: () => void;
  onOpenModels?: () => void;
  apiProviders?: ProviderConnection[];
  modelSelection?: ModelSelection;
  apiBusy?: boolean;
  onSaveModelSelection?: (selection: ModelSelection) => Promise<void>;
  onRefreshApiProviders?: () => Promise<void>;
}) {
  const [snapshot, setSnapshot] = useState<ProviderHubSnapshot | null>(null);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const [scopeProjectId, setScopeProjectId] = useState<string | null>(activeProjectId ?? null);
  const [authFlows, setAuthFlows] = useState<Record<string, ProviderAuthFlowState>>({});
  const [tests, setTests] = useState<Record<string, ProviderInstanceTestResult>>({});
  const [refreshingModelsId, setRefreshingModelsId] = useState('');
  const [testingId, setTestingId] = useState('');
  const [authBusyId, setAuthBusyId] = useState('');
  const [loading, setLoading] = useState(nativeAvailable);
  const [saving, setSaving] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function applySnapshot(next: ProviderHubSnapshot, preferredSelection?: string) {
    setSnapshot(next);
    setSelectedInstanceId(current => {
      if (preferredSelection && next.config.instances.some(i => i.id === preferredSelection)) {
        return preferredSelection;
      }
      if (current && next.config.instances.some(i => i.id === current)) {
        return current;
      }
      if (
        next.config.defaultInstanceId !== 'locallm' &&
        next.config.instances.some(i => i.id === next.config.defaultInstanceId)
      ) {
        return next.config.defaultInstanceId;
      }
      return next.config.instances[0]?.id ?? null;
    });
    if (onChanged) {
      const legacy = snapshotToLegacyState(next);
      onChanged(legacy.config, legacy.statuses);
    }
  }

  async function refreshAll() {
    if (!nativeAvailable || typeof api.getProviderHubSnapshot !== 'function') return;
    setLoading(true);
    setError('');
    try {
      const snap = await api.getProviderHubSnapshot();
      applySnapshot(snap);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshAll();
  }, []);

  // Subscribe to live in-app CLI authorization events and auto-refresh on completion.
  useEffect(() => {
    if (!nativeAvailable || typeof api.onProviderAuth !== 'function') return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void api
      .onProviderAuth(flow => {
        if (!active) return;
        setAuthFlows(current => ({ ...current, [flow.instanceId]: flow }));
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
    setRefreshingModelsId(instanceId);
    try {
      const probed = await api.probeProviderInstance(instanceId);
      setSnapshot(current => {
        if (!current) return current;
        const nextStatuses = current.statuses.some(s => s.instanceId === instanceId)
          ? current.statuses.map(s => (s.instanceId === instanceId ? probed : s))
          : [...current.statuses, probed];
        const nextSnap: ProviderHubSnapshot = {
          ...current,
          statuses: nextStatuses,
          checkedAt: probed.checkedAt || Date.now(),
        };
        if (onChanged) {
          const legacy = snapshotToLegacyState(nextSnap);
          onChanged(legacy.config, legacy.statuses);
        }
        return nextSnap;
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
    if (!nativeAvailable || typeof api.upsertProviderInstance !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const nextSnap = await api.upsertProviderInstance(nextInstance);
      applySnapshot(nextSnap, nextInstance.id);
      if (successNotice) setNotice(successNotice);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSetDefault(instanceId: string, label: string) {
    if (!snapshot || !nativeAvailable || typeof api.saveProviderHubConfig !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const savedCfg = await api.saveProviderHubConfig({
        ...snapshot.config,
        defaultInstanceId: instanceId,
      });
      const nextSnap: ProviderHubSnapshot = {
        ...snapshot,
        config: savedCfg,
        statuses: snapshot.statuses.map(s => ({
          ...s,
          isDefault: s.instanceId === instanceId,
          enabled: s.instanceId === instanceId ? true : s.enabled,
        })),
      };
      applySnapshot(nextSnap, instanceId === 'locallm' ? undefined : instanceId);
      setNotice(`Default provider set to ${label}.`);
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
      setNotice(`Removed provider instance “${displayName}”.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleAuthorize(instanceId: string) {
    if (!nativeAvailable || typeof api.startProviderAuth !== 'function') return;
    setAuthBusyId(instanceId);
    setError('');
    try {
      const flow = await api.startProviderAuth(instanceId);
      setAuthFlows(current => ({ ...current, [instanceId]: flow }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAuthBusyId('');
    }
  }

  async function handleOpenTerminalAuth(instanceId: string) {
    if (!nativeAvailable || typeof api.openProviderAuthTerminal !== 'function') return;
    setAuthBusyId(instanceId);
    setError('');
    try {
      const flow = await api.openProviderAuthTerminal(instanceId);
      setAuthFlows(current => ({ ...current, [instanceId]: flow }));
      setNotice(flow.message);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAuthBusyId('');
    }
  }

  async function handleCancelAuth(instanceId: string) {
    if (!nativeAvailable || typeof api.cancelProviderAuth !== 'function') return;
    try {
      const flow = await api.cancelProviderAuth(instanceId);
      setAuthFlows(current => ({ ...current, [instanceId]: flow }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function handleSubmitAuthInput(instanceId: string, input: string) {
    if (!nativeAvailable || typeof api.submitProviderAuthInput !== 'function') return;
    setAuthBusyId(instanceId);
    setError('');
    try {
      const flow = await api.submitProviderAuthInput(instanceId, input);
      setAuthFlows(current => ({ ...current, [instanceId]: flow }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAuthBusyId('');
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
        const nextSnap = {
          ...current,
          statuses: current.statuses.map(s => (s.instanceId === instanceId ? nextStatus : s)),
        };
        if (onChanged) {
          const legacy = snapshotToLegacyState(nextSnap);
          onChanged(legacy.config, legacy.statuses);
        }
        return nextSnap;
      });
      setNotice('Signed out of provider.');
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
      setTests(current => ({ ...current, [instanceId]: result }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTestingId('');
    }
  }

  function handleOpenAuthUrl(url: string) {
    void openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }

  const config = snapshot?.config;
  const drivers = snapshot?.drivers ?? [];
  const statuses = snapshot?.statuses ?? [];
  const selectedInstance = config?.instances.find(i => i.id === selectedInstanceId) ?? null;
  const selectedStatus = selectedInstance
    ? statuses.find(s => s.instanceId === selectedInstance.id)
    : undefined;
  const selectedDriver = selectedInstance
    ? drivers.find(d => d.kind === selectedInstance.driver)
    : undefined;
  const isNativeDefault = !config || config.defaultInstanceId === 'locallm';

  return (
    <div className="settings-page ph-page">
      <SettingsScopeBar
        projects={projects}
        selectedProjectId={scopeProjectId}
        onSelectProjectId={setScopeProjectId}
      />

      <div className="ph-header-bar">
        <div className="ph-header-title-group">
          <h1>Connections</h1>
          <button
            type="button"
            className="secondary t3-compact-btn"
            aria-label="Add account"
            title="Add another Codex, Claude, Antigravity, Grok or OpenCode account"
            disabled={!nativeAvailable || saving || drivers.length === 0}
            onClick={() => setAddModalOpen(true)}
          >
            <Plus size={14} /> Add account
          </button>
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
      </div>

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
      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}

      {config ? (
        <div className="ph-master-detail">
          <ProviderInstanceList
            config={config}
            statuses={statuses}
            selectedInstanceId={selectedInstance?.id ?? null}
            scopeProjectId={scopeProjectId}
            busy={saving || !nativeAvailable}
            onSelect={setSelectedInstanceId}
            onToggleEnabled={(inst, enabled) => void handleToggleEnabled(inst, enabled)}
            onAddProvider={() => setAddModalOpen(true)}
          />

          {selectedInstance ? (
            <ProviderDetailPane
              key={selectedInstance.id}
              instance={selectedInstance}
              driver={selectedDriver}
              status={selectedStatus}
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
              onAuthorize={() => void handleAuthorize(selectedInstance.id)}
              onOpenTerminalAuth={() => void handleOpenTerminalAuth(selectedInstance.id)}
              onSubmitAuthInput={input => handleSubmitAuthInput(selectedInstance.id, input)}
              onCancelAuth={() => void handleCancelAuth(selectedInstance.id)}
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
      ) : (
        <div className="ph-empty-models" role="status">
          {loading ? 'Loading providers…' : 'Open LocalLM desktop app to manage CLI providers.'}
        </div>
      )}

      {apiProviders && modelSelection && onSaveModelSelection && onRefreshApiProviders && (
        <section className="preference-section" aria-labelledby="api-keys-heading">
          <div className="preference-section-heading">
            <h2 id="api-keys-heading">API keys</h2>
            <p>Direct HTTP endpoints verified with your own API key.</p>
          </div>
          <Providers
            providers={apiProviders}
            selection={modelSelection}
            busy={Boolean(apiBusy)}
            onSaveSelection={onSaveModelSelection}
            onRefresh={onRefreshApiProviders}
          />
        </section>
      )}

      <section className="preference-section" aria-labelledby="native-runtime-heading">
        <div className="preference-section-heading">
          <h2 id="native-runtime-heading">Built-in LocalLM &amp; API runtime</h2>
          <p>Switch back to local GGUF models or direct HTTP API endpoints at any time.</p>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title ph-inline-title">
                <Cpu size={14} aria-hidden="true" />
                LocalLM Native runtime
              </span>
              <span className="preference-desc">
                {isNativeDefault
                  ? 'Currently active as the default chat and voice provider.'
                  : 'Use your local llama.cpp GGUF models or direct API keys as default.'}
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
                  onClick={() => void handleSetDefault('locallm', 'LocalLM Native')}
                >
                  Use LocalLM Native
                </button>
              )}
              {onOpenModels && (
                <button
                  type="button"
                  className="secondary t3-compact-btn"
                  onClick={onOpenModels}
                >
                  Models &amp; API keys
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
        />
      )}
    </div>
  );
}
