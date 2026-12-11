import { useEffect, useState } from 'react';
import { Check, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { formatProviderVersion } from '../../lib/providerHub';
import type {
  DriverDescriptor,
  FavoriteProviderModel,
  HarnessReasoningEffort,
  ProviderAuthFlowState,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
  ProviderInstanceTestResult,
} from '../../lib/types';
import { SettingsFieldRow } from '../SettingsLayout';
import { ProviderAuthSection } from './ProviderAuthSection';
import { ProviderEnvSection } from './ProviderEnvSection';
import { ProviderIcon } from './ProviderIcon';
import { ProviderModelsSection } from './ProviderModelsSection';
import { ProviderRuntimeForm } from './ProviderRuntimeForm';

export function ProviderDetailPane({
  instance,
  driver,
  status,
  authFlow,
  testResult,
  favorites,
  isDefault,
  canRemove,
  nativeAvailable,
  saving,
  refreshingModels,
  testing,
  authBusy,
  onSaveInstance,
  onSetDefault,
  onRemoveInstance,
  onRefreshModels,
  onToggleFavorite,
  onAuthorize,
  onOpenTerminalAuth,
  onSubmitAuthInput,
  onCancelAuth,
  onLogout,
  onTest,
  onOpenUrl,
}: {
  instance: ProviderInstanceConfig;
  driver: DriverDescriptor | undefined;
  status: ProviderInstanceStatus | undefined;
  authFlow: ProviderAuthFlowState | undefined;
  testResult: ProviderInstanceTestResult | undefined;
  favorites: FavoriteProviderModel[];
  isDefault: boolean;
  canRemove: boolean;
  nativeAvailable: boolean;
  saving: boolean;
  refreshingModels: boolean;
  testing: boolean;
  authBusy: boolean;
  onSaveInstance: (next: ProviderInstanceConfig, notice?: string) => Promise<void>;
  onSetDefault: () => void;
  onRemoveInstance: () => void;
  onRefreshModels: () => void;
  onToggleFavorite: (modelId: string) => void;
  onAuthorize: () => void;
  onOpenTerminalAuth: () => void;
  onSubmitAuthInput?: (input: string) => Promise<void>;
  onCancelAuth: () => void;
  onLogout: () => void;
  onTest: () => void;
  onOpenUrl: (url: string) => void;
}) {
  const [draft, setDraft] = useState<ProviderInstanceConfig>(instance);
  const [launchArgsText, setLaunchArgsText] = useState(instance.launchArgs.join(' '));
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraft(instance);
    setLaunchArgsText(instance.launchArgs.join(' '));
    setDirty(false);
  }, [instance]);

  function patchDraft(patch: Partial<ProviderInstanceConfig>) {
    setDraft(current => ({ ...current, ...patch }));
    setDirty(true);
  }

  async function commitDraft() {
    const parsedArgs = launchArgsText
      .split(/\s+/)
      .map(s => s.trim())
      .filter(Boolean);
    const cleanedEnv = draft.env.filter(v => v.name.trim().length > 0);
    await onSaveInstance(
      {
        ...draft,
        displayName: draft.displayName.trim() || driver?.displayName || draft.driver,
        launchArgs: parsedArgs,
        env: cleanedEnv,
      },
      `Saved ${draft.displayName.trim() || driver?.displayName || draft.id} configuration.`,
    );
    setDirty(false);
  }

  async function commitImmediate(patch: Partial<ProviderInstanceConfig>, notice?: string) {
    const next: ProviderInstanceConfig = {
      ...draft,
      ...patch,
      launchArgs: launchArgsText
        .split(/\s+/)
        .map(s => s.trim())
        .filter(Boolean),
    };
    setDraft(next);
    setDirty(false);
    await onSaveInstance(next, notice);
  }

  const version = formatProviderVersion(status?.version);

  return (
    <div className="ph-detail-pane" role="region" aria-label={draft.displayName || draft.id}>
      <div className="ph-detail-header">
        <div className="ph-detail-header-left">
          <ProviderIcon driver={draft.driver} size={20} />
          <h2>{draft.displayName || driver?.displayName || draft.id}</h2>
          {status?.protocol && <span className="t3-pill">{status.protocol}</span>}
          {isDefault && <span className="t3-pill active">Default</span>}
        </div>
        <div className="ph-detail-header-right">
          {version && <span className="ph-instance-version">{version}</span>}
          {!isDefault && (
            <button
              type="button"
              className="secondary t3-compact-btn"
              disabled={saving}
              onClick={onSetDefault}
            >
              <Check size={12} />
              Set default
            </button>
          )}
          {dirty && (
            <button
              type="button"
              className="primary t3-compact-btn"
              disabled={saving}
              onClick={() => void commitDraft()}
            >
              <Save size={12} />
              Save changes
            </button>
          )}
          {canRemove && (
            <button
              type="button"
              className="icon-button ph-danger-btn"
              aria-label={`Remove ${draft.displayName}`}
              title={`Remove ${draft.displayName}`}
              disabled={saving}
              onClick={onRemoveInstance}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      <ProviderAuthSection
        instance={draft}
        status={status}
        authFlow={authFlow}
        testResult={testResult}
        nativeAvailable={nativeAvailable}
        testing={testing}
        authBusy={authBusy}
        onAuthorize={onAuthorize}
        onOpenTerminalAuth={onOpenTerminalAuth}
        onSubmitAuthInput={onSubmitAuthInput}
        onCancelAuth={onCancelAuth}
        onLogout={onLogout}
        onTest={onTest}
        onRetry={onRefreshModels}
        onOpenUrl={onOpenUrl}
      />

      <div className="ph-detail-section">
        <SettingsFieldRow
          htmlFor={`ph-display-name-${draft.id}`}
          label="Display name"
          description="Shown in the Providers sidebar and model picker."
          control={
            <input
              id={`ph-display-name-${draft.id}`}
              type="text"
              aria-label="Display name"
              value={draft.displayName}
              maxLength={120}
              disabled={saving}
              onChange={e => patchDraft({ displayName: e.target.value })}
              onKeyDown={e => {
                if (e.key === 'Enter' && dirty) {
                  e.preventDefault();
                  void commitDraft();
                }
              }}
            />
          }
        />
      </div>

      <ProviderRuntimeForm
        instance={draft}
        driver={driver}
        supportedModes={status?.supportedModes}
        resolvedPath={status?.resolvedPath}
        launchArgsText={launchArgsText}
        disabled={saving}
        onChangeField={(key, value) => patchDraft({ [key]: value })}
        onChangeLaunchArgsText={value => {
          setLaunchArgsText(value);
          setDirty(true);
        }}
        onChangeApprovalMode={mode => patchDraft({ approvalMode: mode })}
      />

      <ProviderEnvSection
        instance={draft}
        driver={driver}
        disabled={saving}
        onChangeEnv={nextEnv => patchDraft({ env: nextEnv })}
      />

      <ProviderModelsSection
        instance={draft}
        status={status}
        favorites={favorites}
        refreshing={refreshingModels}
        saving={saving}
        nativeAvailable={nativeAvailable}
        onRefreshModels={onRefreshModels}
        onSelectModel={modelId =>
          void commitImmediate({ model: modelId }, `Active model set to ${modelId}.`)
        }
        onSelectEffort={(reasoningEffort: HarnessReasoningEffort) =>
          void commitImmediate({ reasoningEffort }, 'Default reasoning effort updated.')
        }
        onToggleFavorite={onToggleFavorite}
        onToggleHidden={modelId => {
          const isHidden = draft.hiddenModels.includes(modelId);
          const nextHidden = isHidden
            ? draft.hiddenModels.filter(id => id !== modelId)
            : [...draft.hiddenModels, modelId];
          void commitImmediate({ hiddenModels: nextHidden });
        }}
        onAddCustomModel={(id, name) => {
          const nextCustom = [
            ...draft.customModels.filter(m => m.id !== id),
            { id, name },
          ];
          void commitImmediate(
            { customModels: nextCustom },
            `Added custom model “${name}”.`,
          );
        }}
        onRemoveCustomModel={modelId => {
          const nextCustom = draft.customModels.filter(m => m.id !== modelId);
          const nextModel = draft.model === modelId ? '' : draft.model;
          void commitImmediate(
            { customModels: nextCustom, model: nextModel },
            `Removed custom model “${modelId}”.`,
          );
        }}
      />

      {dirty && (
        <div className="t3-row-actions">
          <button
            type="button"
            className="primary t3-compact-btn"
            disabled={saving}
            onClick={() => void commitDraft()}
          >
            <Save size={13} />
            Save changes
          </button>
          <button
            type="button"
            className="secondary t3-compact-btn"
            disabled={saving}
            onClick={() => {
              setDraft(instance);
              setLaunchArgsText(instance.launchArgs.join(' '));
              setDirty(false);
            }}
          >
            Discard
          </button>
        </div>
      )}

      {(status?.safetyNote || driver?.safetyNote) && (
        <p className="preference-footnote">
          <ShieldCheck size={14} />
          {status?.safetyNote || driver?.safetyNote}
        </p>
      )}
    </div>
  );
}
