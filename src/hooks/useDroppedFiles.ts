import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { AttachContext } from '../lib/quotes';
import { composeMessage, droppedItemToAttachment, readAttachment, type Attachment } from '../lib/attachments';
import { deliverToDropTarget } from '../lib/dropTargets';
import { isThreadFile } from '../lib/threadFile';
import type { WorkspaceIndex } from '../lib/types';
import { useNativeFileDrop, type ResolvedDropTarget } from './useNativeFileDrop';
import type { SessionRun } from './useSessionRuns';

interface DropContext {
  sessionKey: string;
  activeId: string | null;
  workspaceIndex: WorkspaceIndex;
  attachmentDrafts: Record<string, Attachment[]>;
  busy: boolean;
  generating: boolean;
}

interface DropActions {
  draft: () => string;
  updateRun: (owner: string, patch: Partial<SessionRun>) => void;
  showChat: () => void;
  setAttachmentDrafts: Dispatch<SetStateAction<Record<string, Attachment[]>>>;
  setWorkspaceIndex: (index: WorkspaceIndex) => void;
  rememberLastProject: (id: string) => void;
  touchProject: (index: WorkspaceIndex, id: string) => WorkspaceIndex;
  openProject: (id: string) => void;
  /** A new thread gained a folder, so its coding tools apply. */
  useWorkspaceTools: () => void;
  /** Names a file in the draft. Returns a problem, if there is one. */
  attachContext: AttachContext;
  /** Opens a thread that came from another computer. */
  openThreadFile: (path: string) => void;
}

/** Files attach to the open draft. Folders open as a workspace or join the projects. */
export function useDroppedFiles(context: DropContext, actions: DropActions) {
  const latest = useRef({ context, actions });
  latest.current = { context, actions };

  const attachToMainDraft = useCallback((added: Attachment[], owner: string) => {
    const existing = latest.current.context.attachmentDrafts[owner] ?? [];
    if (existing.length + added.length > 8) {
      return 'Attach up to 8 files per message.';
    }
    try {
      composeMessage(latest.current.actions.draft(), [...existing, ...added]);
    } catch (e) {
      return errorMessage(e);
    }
    latest.current.actions.setAttachmentDrafts(drafts => ({
      ...drafts,
      [owner]: [...(drafts[owner] ?? []), ...added],
    }));
    return '';
  }, []);

  const handleBrowserSidebarDropFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const owner = latest.current.context.sessionKey;
    try {
      const added = await Promise.all(files.map(readAttachment));
      const limitErr = attachToMainDraft(added, owner);
      latest.current.actions.updateRun(owner, { error: limitErr });
      if (!limitErr) latest.current.actions.showChat();
    } catch (e) {
      latest.current.actions.updateRun(owner, { error: errorMessage(e) });
      latest.current.actions.showChat();
    }
  }, [attachToMainDraft]);

  const handleNativeDropPaths = useCallback(async (paths: string[], target: ResolvedDropTarget) => {
    if (!nativeAvailable || !paths.length) return;
    if (paths.length === 1 && isThreadFile(paths[0])) { latest.current.actions.openThreadFile(paths[0]); return; }
    const owner = latest.current.context.sessionKey;
    const conversationId = latest.current.context.activeId;
    try {
      const items = await api.readDroppedPaths(paths);
      const directories: { path: string; name: string }[] = [];
      const attachments: Attachment[] = [];
      const errors: string[] = [];
      const references: { path: string; name: string }[] = [];

      for (const item of items) {
        if (item.kind === 'directory') {
          directories.push({ path: item.path, name: item.name });
        } else if (item.kind === 'reference') {
          references.push({ path: item.path, name: item.name });
        } else if (item.kind === 'error') {
          errors.push(item.message);
        } else {
          const att = droppedItemToAttachment(item);
          if (att) attachments.push(att);
        }
      }

      const notices: string[] = [];

      if (directories.length) {
        let nextIndex = latest.current.context.workspaceIndex;
        const addedNames: string[] = [];
        let firstOpenedPath: string | null = null;

        const saveFolderAsProject = async (dir: { path: string; name: string }) => {
          const existing = nextIndex.projects.find(p => p.path === dir.path);
          if (existing) {
            nextIndex = latest.current.actions.touchProject(nextIndex, existing.id);
            latest.current.actions.setWorkspaceIndex(nextIndex);
            latest.current.actions.rememberLastProject(existing.id);
            return existing;
          }
          const id = crypto.randomUUID();
          const savedIndex = await api.saveProject({ id, name: dir.name.slice(0, 120) || 'Project', path: dir.path });
          nextIndex = savedIndex;
          latest.current.actions.setWorkspaceIndex(savedIndex);
          const saved = savedIndex.projects.find(p => p.id === id) ?? savedIndex.projects.find(p => p.path === dir.path);
          if (saved?.id) latest.current.actions.rememberLastProject(saved.id);
          addedNames.push(dir.name);
          return saved ?? null;
        };

        for (let i = 0; i < directories.length; i += 1) {
          const dir = directories[i];
          try {
            if (target.zone !== 'sidebar' && i === 0 && !latest.current.context.busy && !latest.current.context.generating) {
              const result = await api.setTaskWorkspace(dir.path, conversationId);
              nextIndex = result.workspace;
              latest.current.actions.setWorkspaceIndex(result.workspace);
              latest.current.actions.rememberLastProject(result.project.id);
              latest.current.actions.openProject(result.project.id);
              if (!conversationId) latest.current.actions.useWorkspaceTools();
              firstOpenedPath = dir.name;
            } else {
              const saved = await saveFolderAsProject(dir);
              if (target.zone === 'sidebar' && i === directories.length - 1 && saved?.id) {
                latest.current.actions.openProject(saved.id);
              }
            }
          } catch (e) {
            // Fall back to registering as a project if the active thread cannot switch mid-turn.
            try {
              await saveFolderAsProject(dir);
              notices.push(`Added "${dir.name}" to projects.`);
            } catch {
              errors.push(errorMessage(e));
            }
          }
        }

        if (firstOpenedPath) {
          notices.push(`Opened "${firstOpenedPath}" as workspace.`);
        } else if (addedNames.length === 1) {
          notices.push(`Added "${addedNames[0]}" to projects.`);
        } else if (addedNames.length > 1) {
          notices.push(`Added ${addedNames.length} folders to projects.`);
        }
      }

      if (target.zone === 'sidechat' && (attachments.length || errors.length)) {
        if (deliverToDropTarget(target.element, { attachments, errors })) {
          if (notices.length) latest.current.actions.updateRun(owner, { notice: notices.join(' ') });
          return;
        }
      }

      if (attachments.length) {
        const limitErr = attachToMainDraft(attachments, owner);
        if (limitErr) errors.push(limitErr);
      }

      if (references.length) {
        const problem = latest.current.actions.attachContext(references.map(item => item.path).join('\n'));
        if (problem) errors.push(problem);
        else notices.push(references.length === 1 ? `Added the path of ${references[0].name} to your draft.` : `Added ${references.length} file paths to your draft.`);
      }

      latest.current.actions.updateRun(owner, {
        error: errors.length ? errors.join(' ') : '',
        ...(notices.length ? { notice: notices.join(' ') } : {}),
      });
      if (attachments.length || references.length || (directories.length && target.zone !== 'sidebar') || errors.length) {
        latest.current.actions.showChat();
      }
    } catch (e) {
      latest.current.actions.updateRun(owner, { error: errorMessage(e) });
      latest.current.actions.showChat();
    }
  }, [attachToMainDraft]);

  return { nativeDrop: useNativeFileDrop(handleNativeDropPaths), handleBrowserSidebarDropFiles };
}
