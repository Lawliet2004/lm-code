import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ChevronRight, FolderOpen, ShieldCheck } from 'lucide-react';
import { errorMessage } from '../lib/api';
import type { ProviderHub } from '../hooks/useProviderHub';
import type {
  AccessMode,
  HarnessDetectionStatus,
  HarnessKind,
  ModelSelection,
  ProviderConnection,
} from '../lib/types';
import type { Page } from './Sidebar';
import { ApprovalSegmented, approvalNotes } from './ApprovalSegmented';
import { ProjectDocuments } from './ProjectDocuments';
import { DefaultProviderControl } from '../settings/providers/DefaultProviderControl';
import { WorkModeToggle } from '../knowledge/components/WorkModeToggle';

export function GeneralSettings({
  accessMode,
  onAccessMode,
  busy,
  nativeAvailable,
  projectPath,
  scopeLabel,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
  onSetDefaultProvider,
  onChooseWorkspace,
  onPage,
}: {
  accessMode: AccessMode;
  onAccessMode: (mode: AccessMode) => void;
  busy: boolean;
  nativeAvailable: boolean;
  projectPath?: string;
  modelLabel?: string;
  scopeLabel?: string;
  activeHarness?: HarnessKind;
  externalHarnesses?: HarnessDetectionStatus[];
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
  onSetDefaultProvider?: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection; applyToDraft?: boolean },
  ) => Promise<void>;
  onChooseWorkspace?: (path: string) => Promise<string>;
  onPage: (page: Page) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [savingDefault, setSavingDefault] = useState(false);
  const [defaultError, setDefaultError] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const disabled = busy || !nativeAvailable;

  async function updateDefaultProvider(
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection },
  ) {
    if (!onSetDefaultProvider || savingDefault) return;
    setSavingDefault(true);
    setDefaultError('');
    try {
      await onSetDefaultProvider(instanceId, { ...options, applyToDraft: true });
    } catch (e) {
      setDefaultError(errorMessage(e));
    } finally {
      setSavingDefault(false);
    }
  }

  async function chooseProjectFolder() {
    if (!onChooseWorkspace || !nativeAvailable) return;
    setChoosing(true);
    setWorkspaceError('');
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Choose workspace folder',
      });
      if (typeof selected === 'string') {
        await onChooseWorkspace(selected);
      }
    } catch (e) {
      setWorkspaceError(errorMessage(e));
    } finally {
      setChoosing(false);
    }
  }

  return (
    <div className="settings-page general-settings">
      <div className="page-heading">
        <h1>General</h1>
        <p>Choose how you work, what the assistant can do and which files it can use.</p>
      </div>

      <WorkModeToggle detailed disabled={busy} />

      {providerHub?.snapshot?.config && onSetDefaultProvider && (
        <>
          <DefaultProviderControl
            variant="settings"
            config={providerHub.snapshot.config}
            statuses={providerHub.snapshot.statuses}
            providers={providers}
            preferredModel={preferredModel}
            runtimeModelPath={runtimeModelPath}
            busy={busy || savingDefault}
            nativeAvailable={nativeAvailable}
            onSelectDefaultProvider={id => updateDefaultProvider(id)}
            onSelectDefaultExternalModel={(id, modelId) =>
              updateDefaultProvider(id, { modelId })
            }
            onSelectDefaultBuiltInModel={selection =>
              updateDefaultProvider('locallm', { preferredModel: selection })
            }
            onOpenHarnesses={() => onPage('harnesses')}
            onOpenApiProviders={() => onPage('api-providers')}
            onOpenModels={() => onPage('models')}
          />
          {defaultError && (
            <p className="settings-error" role="alert">
              {defaultError}
            </p>
          )}
        </>
      )}

      <section className="preference-section" aria-labelledby="permissions-heading">
        <div className="preference-section-heading">
          <h2 id="permissions-heading"><ShieldCheck size={17} aria-hidden="true" />Permissions</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row preference-row-approve">
            <div className="preference-copy">
              <span className="preference-title" id="general-access-label">
                Tool approval
              </span>
              <span className="preference-desc">Choose when tools need your approval.</span>
            </div>
            <ApprovalSegmented
              value={accessMode}
              onChange={onAccessMode}
              disabled={disabled}
              name="general-access"
              labelledBy="general-access-label"
            />
          </div>
          <button
            type="button"
            className="preference-row preference-nav"
            aria-labelledby="general-tools-title"
            aria-describedby="general-tools-desc"
            onClick={() => onPage('tools')}
          >
            <span className="preference-copy">
              <span className="preference-title" id="general-tools-title">
                Tools &amp; permissions
              </span>
              <span className="preference-desc" id="general-tools-desc">
                Choose which tools the assistant can use.
              </span>
            </span>
            <ChevronRight size={17} className="preference-nav-chevron" />
          </button>
        </div>
        <p className={`preference-footnote ${accessMode === 'fullAccess' ? 'permission-caution' : ''}`}>
          <ShieldCheck size={14} />
          {approvalNotes[accessMode]}{' '}
          {scopeLabel ? `Applies to “${scopeLabel}” and new chats.` : 'Applies to new chats.'}
        </p>
      </section>

      <section className="preference-section" aria-labelledby="workspace-heading">
        <div className="preference-section-heading">
          <h2 id="workspace-heading"><FolderOpen size={17} aria-hidden="true" />Workspace</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title" id="general-project-title">
                Project folder
              </span>
              <span className="preference-desc settings-path" id="general-project-desc">
                {projectPath || 'No workspace folder selected for this conversation.'}
              </span>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={!nativeAvailable || busy || choosing || !onChooseWorkspace}
              onClick={() => void chooseProjectFolder()}
            >
              <FolderOpen size={14} aria-hidden="true" />
              <span>{choosing ? 'Choosing…' : projectPath ? 'Change folder' : 'Choose folder'}</span>
            </button>
          </div>
        </div>
        {workspaceError && (
          <p className="settings-error" role="alert">
            {workspaceError}
          </p>
        )}
      </section>

      <ProjectDocuments key={projectPath} root={projectPath} busy={busy} />
    </div>
  );
}
