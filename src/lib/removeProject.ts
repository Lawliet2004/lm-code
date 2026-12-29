import { confirm } from '@tauri-apps/plugin-dialog';
import { api, nativeAvailable } from './api';
import { removeProjectActions, removeProjectSettings } from './projectSettings';
import type { Project, WorkspaceIndex } from './types';

export type DeleteChats = (ids: string[], committed?: boolean) => Promise<void> | void;

export async function removeProject(project: Project, index: WorkspaceIndex, onDelete?: DeleteChats) {
  const ids = Object.keys(index.tasks).filter(id => index.tasks[id].projectId === project.id);
  const message = `Remove "${project.name}" from the project section?\n\nFiles on disk will stay in place.${ids.length ? ' You can choose whether to keep its threads next.' : ''}`;
  const approved = nativeAvailable
    ? await confirm(message, { title: 'Remove project folder?', kind: 'warning' })
    : window.confirm(message);
  if (!approved) return null;

  const prompt = `Permanently delete ${ids.length} chat${ids.length === 1 ? '' : 's'} from "${project.name}"? Kept threads move to No Project.`;
  const erase = ids.length > 0 && (nativeAvailable
    ? await confirm(prompt, { title: 'Project history', kind: 'warning', okLabel: 'Delete threads permanently', cancelLabel: 'Keep threads' })
    : window.confirm(prompt));
  let updated: WorkspaceIndex;
  if (nativeAvailable) {
    updated = erase ? await api.removeProject(project.id, ids) : await api.removeProject(project.id);
    if (erase) await onDelete?.(ids, true);
  } else {
    const tasks = { ...index.tasks };
    for (const id of ids) {
      if (erase) delete tasks[id];
      else tasks[id] = { ...tasks[id], projectId: null, detached: true };
    }
    if (erase) await onDelete?.(ids);
    updated = { ...index, tasks, projects: index.projects.filter(p => p.id !== project.id),
      lastProjectId: index.lastProjectId === project.id ? null : index.lastProjectId };
  }
  removeProjectSettings(project.id);
  removeProjectActions(project.path);
  return updated;
}
