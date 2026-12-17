import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { Brain, ChevronRight, FolderOpen, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { api, errorMessage, type MemoryFact } from '../lib/api';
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
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [newFact, setNewFact] = useState('');
  const [factsError, setFactsError] = useState('');
  const [savingFact, setSavingFact] = useState(false);
  const memoryScope = projectPath || 'global';
  const disabled = busy || !nativeAvailable;

  useEffect(() => {
    if (!nativeAvailable || typeof api.listFacts !== 'function') {
      setFacts([]);
      return;
    }
    let disposed = false;
    setFactsError('');
    void api.listFacts(memoryScope, 50)
      .then(list => { if (!disposed) setFacts(Array.isArray(list) ? list : []); })
      .catch(e => { if (!disposed) setFactsError(errorMessage(e)); });
    return () => { disposed = true; };
  }, [nativeAvailable, memoryScope]);

  async function handleTeachFact() {
    const trimmed = newFact.trim();
    if (!trimmed || savingFact || !nativeAvailable || typeof api.teachFact !== 'function') return;
    setSavingFact(true);
    setFactsError('');
    try {
      const saved = await api.teachFact(memoryScope, trimmed);
      setFacts(prev => [saved, ...prev.filter(item => item.id !== saved.id)]);
      setNewFact('');
    } catch (e) {
      setFactsError(errorMessage(e));
    } finally {
      setSavingFact(false);
    }
  }

  async function handleForgetFact(id: string) {
    if (savingFact || !nativeAvailable || typeof api.forgetFact !== 'function') return;
    setFactsError('');
    try {
      await api.forgetFact(id);
      setFacts(prev => prev.filter(item => item.id !== id));
    } catch (e) {
      setFactsError(errorMessage(e));
    }
  }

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

      <section className="preference-section" aria-labelledby="memory-heading">
        <div className="preference-section-heading">
          <h2 id="memory-heading"><Brain size={17} aria-hidden="true" />Memory</h2>
        </div>
        <div className="preference-group">
          <form
            className="preference-row memory-add-row"
            onSubmit={e => {
              e.preventDefault();
              void handleTeachFact();
            }}
          >
            <input
              type="text"
              aria-label="Remember a fact"
              placeholder={projectPath ? 'Add a fact for this workspace…' : 'Add a global fact…'}
              value={newFact}
              disabled={disabled || savingFact}
              maxLength={500}
              onChange={e => setNewFact(e.target.value)}
            />
            <button type="submit" className="secondary" disabled={disabled || savingFact || !newFact.trim()}>
              <Plus size={14} aria-hidden="true" />
              <span>Save</span>
            </button>
          </form>
          {facts.length === 0 ? (
            <div className="preference-row">
              <span className="preference-desc">No saved facts for {projectPath ? 'this workspace' : 'global scope'} yet.</span>
            </div>
          ) : (
            facts.map(item => (
              <div className="preference-row memory-fact-row" key={item.id}>
                <span className="preference-copy">
                  <span className="preference-title">{item.fact}</span>
                  <span className="preference-desc">{item.source}</span>
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Forget fact: ${item.fact}`}
                  title="Forget fact"
                  disabled={disabled}
                  onClick={() => void handleForgetFact(item.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))
          )}
        </div>
        {factsError && (
          <p className="settings-error" role="alert">
            {factsError}
          </p>
        )}
      </section>
    </div>
  );
}
