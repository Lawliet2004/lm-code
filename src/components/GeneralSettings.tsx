import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ChevronRight, FolderOpen, ShieldCheck } from 'lucide-react';
import { errorMessage } from '../lib/api';
import type { AccessMode, HarnessDetectionStatus, HarnessKind } from '../lib/types';
import type { Page } from './Sidebar';
import { ApprovalSegmented, approvalNotes } from './ApprovalSegmented';
import { ProjectDocuments } from './ProjectDocuments';
import { WorkModeToggle } from '../knowledge/components/WorkModeToggle';

export function GeneralSettings({
  accessMode,
  onAccessMode,
  busy,
  nativeAvailable,
  projectPath,
  scopeLabel,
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
  onChooseWorkspace?: (path: string) => Promise<string>;
  onPage: (page: Page) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');
  const disabled = busy || !nativeAvailable;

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
        <p>Approvals and workspace essentials.</p>
      </div>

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
              <span className="preference-desc">How much the assistant can do on its own.</span>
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
                Choose which workspace, execution, and connector tools the assistant can use.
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
          <h2 id="workspace-heading">Workspace</h2>
        </div>
        <div className="preference-group">
          <WorkModeToggle disabled={busy} />
          <div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title" id="general-project-title">
                Project folder
              </span>
              <span className="preference-desc" id="general-project-desc">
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

      <ProjectDocuments root={projectPath} busy={busy} />
    </div>
  );
}
