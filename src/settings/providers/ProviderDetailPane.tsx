import { useState } from 'react';
import { ChevronRight, Check, Save, ShieldCheck, Trash2 } from 'lucide-react';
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
  editingName,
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
  editingName?: boolean;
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
  onSaveInstance: (next: ProviderInstanceConfig, notice?: string) => Promise<boolean>;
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
  // A probe may finish between keystrokes. Follow the live instance only
  // while clean, and snapshot all editable fields together on the first edit.
  const [edit, setEdit] = useState<{ draft: ProviderInstanceConfig; args: string }>();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const draft = edit?.draft ?? instance;
  const launchArgsText = edit?.args ?? instance.launchArgs.join(' ');
  const dirty = !!edit;

  function patchDraft(patch: Partial<ProviderInstanceConfig>) {
    setEdit(current => ({
      draft: { ...(current?.draft ?? instance), ...patch },
      args: current?.args ?? instance.launchArgs.join(' '),
    }));
  }

  async function commitDraft() {
    if (!draft.displayName.trim() || saving) return;
    const parsedArgs = launchArgsText
      .split(/\s+/)
      .map(s => s.trim())
      .filter(Boolean);
    const cleanedEnv = draft.env.filter(v => v.name.trim().length > 0);
    const saved = await onSaveInstance(
      {
        ...draft,
        displayName: draft.displayName.trim(),
        launchArgs: parsedArgs,
        env: cleanedEnv,
      },
      `Saved ${draft.displayName.trim()}.`,
    );
    if (saved) setEdit(current => current === edit ? undefined : current);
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
    if (await onSaveInstance(next, notice)) setEdit(current => current === edit ? undefined : current);
  }

  const version = formatProviderVersion(status?.version);

  return (
    <div className="ph-detail-pane" role="region" aria-label={draft.displayName || draft.id}>
      <div className="ph-detail-header">
        <div className="ph-detail-header-left">
          <ProviderIcon driver={draft.driver} size={20} />
          <h2>{draft.displayName || driver?.displayName || draft.id}</h2>
          {driver && draft.displayName !== driver.displayName && <span className="ph-driver-name">{driver.displayName}</span>}
          {isDefault && <span className="t3-pill active">Default</span>}
        </div>
        <div className="ph-detail-header-right">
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
              disabled={saving || !draft.displayName.trim()}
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
              onClick={() => setConfirmRemoval(true)}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      {confirmRemoval && (
        <div className="t3-row-actions" role="alert">
          <span>Remove {instance.displayName}? Existing threads will need a new account. Disconnect first to clear saved credentials.</span>
          <button className="secondary" type="button" onClick={() => setConfirmRemoval(false)}>Cancel</button>
          <button className="secondary ph-danger-btn" type="button" disabled={saving} onClick={onRemoveInstance}>Remove account</button>
        </div>
      )}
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
        refreshing={refreshingModels}
        onRetry={onRefreshModels}
        onOpenUrl={onOpenUrl}
      />

      <div className="ph-detail-section">
        <SettingsFieldRow
          htmlFor={`ph-display-name-${draft.id}`}
          label="Display name"
          description="Shown in chat and the model picker."
          control={
            <input
              id={`ph-display-name-${draft.id}`}
              type="text"
              aria-label="Display name"
              data-initial-focus={editingName || undefined}
              onFocus={editingName ? event => event.currentTarget.select() : undefined}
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

      <ProviderModelsSection
        instance={draft}
        status={status}
        favorites={favorites}
        refreshing={refreshingModels}
        saving={saving}
        nativeAvailable={nativeAvailable}
        onRefreshModels={onRefreshModels}
        onSelectModel={modelId =>
          void commitImmediate({ model: modelId, reasoningEffort: '' }, `Active model set to ${modelId}.`)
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
          void commitImmediate({
            hiddenModels: nextHidden,
            ...(!isHidden && draft.model === modelId ? { model: '', reasoningEffort: '' } : {}),
          });
        }}

      />

      <details className="ph-advanced">
        <summary><ChevronRight size={14} aria-hidden="true" />CLI paths, permissions and environment</summary>
        <p className="ph-field-desc">{status?.protocol} {version}</p>
      <ProviderRuntimeForm
        instance={draft}
        driver={driver}
        supportedModes={status?.supportedModes}
        resolvedPath={status?.resolvedPath}
        launchArgsText={launchArgsText}
        disabled={saving}
        onChangeField={(key, value) => patchDraft({ [key]: value })}
        onChangeLaunchArgsText={value => {
          setEdit(current => ({ draft: current?.draft ?? instance, args: value }));
        }}
        onChangeApprovalMode={mode => patchDraft({ approvalMode: mode })}
      />

      <ProviderEnvSection
        instance={draft}
        driver={driver}
        disabled={saving}
        onChangeEnv={nextEnv => patchDraft({ env: nextEnv })}
      />

      </details>
      {dirty && (
        <div className="t3-row-actions">
          <button
            type="button"
            className="primary t3-compact-btn"
            disabled={saving || !draft.displayName.trim()}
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
              setEdit(undefined);
            }}
          >
            Discard
          </button>
        </div>
      )}

      {(status?.safetyNote || driver?.safetyNote) && (
        <p className="preference-footnote">
          <ShieldCheck size={14} />
          <span>{(status?.safetyNote || driver?.safetyNote)!.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part))}</span>
        </p>
      )}
    </div>
  );
}
