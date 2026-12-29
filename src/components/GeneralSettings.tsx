import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ChevronRight, FolderOpen, ShieldCheck } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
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
import { SearchSettings } from './SemanticSearch';
import { ProjectDocuments } from './ProjectDocuments';
import { MemorySettings } from './MemorySettings';
import { NoteFolders } from './NoteFolders';
import { SearchSharing } from './SearchSharing';
import { DefaultProviderControl } from '../settings/providers/DefaultProviderControl';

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
  const memoryScope = projectPath || 'global';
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
        <p>The model, permissions and files new threads start with.</p>
      </div>

      {providerHub?.snapshot?.config && onSetDefaultProvider && (
        <>
          <DefaultProviderControl
            variant="settings"
            config={providerHub.snapshot.config}
            statuses={providerHub.snapshot.statuses}
            providers={providers}
            preferredModel={preferredModel}
            busy={busy || savingDefault}
            nativeAvailable={nativeAvailable}
            onSelectDefaultProvider={id => updateDefaultProvider(id)}
            onSelectDefaultExternalModel={(id, modelId) =>
              updateDefaultProvider(id, { modelId })
            }
            onSelectDefaultBuiltInModel={selection =>
              updateDefaultProvider('lmcode', { preferredModel: selection })
            }
            onOpenHarnesses={() => onPage('harnesses')}
            onOpenApiProviders={() => onPage('api-providers')}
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
          <h2 id="permissions-heading">Permissions</h2>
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
          {scopeLabel ? `Applies to “${scopeLabel}” and new threads.` : 'Applies to new threads.'}
        </p>
      </section>

      <section className="preference-section" aria-labelledby="workspace-heading">
        <div className="preference-section-heading">
          <h2 id="workspace-heading">Workspace</h2>
        </div>
        <div className="preference-group">
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title" id="general-project-title">
                Project folder
              </span>
              <span className="preference-desc settings-path" id="general-project-desc">
                {projectPath || 'No workspace folder selected for this thread.'}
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

      {projectPath && nativeAvailable && typeof api.retrievalStatus === 'function' && <SearchSettings key={`search-${projectPath}`} root={projectPath} />}
      <ProjectDocuments key={projectPath} root={projectPath} busy={busy} />
      {projectPath && nativeAvailable && typeof api.retrievalFolders === 'function' && <NoteFolders key={`notes-${projectPath}`} root={projectPath} />}

      <MemorySettings key={`memory-${memoryScope}`} root={projectPath} disabled={disabled} nativeAvailable={nativeAvailable} />
      {projectPath && nativeAvailable && typeof api.retrievalSharing === 'function' && <SearchSharing key={`sharing-${projectPath}`} root={projectPath} />}
    </div>
  );
}
