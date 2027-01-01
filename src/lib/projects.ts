import type { Conversation, Project, WorkspaceIndex } from './types';

/** All folders shown in the sidebar — only projects the user registered. */
export function allProjects(index: WorkspaceIndex): Project[] {
  return index.projects;
}

export function findProject(index: WorkspaceIndex, id: string | null | undefined): Project | undefined {
  return index.projects.find(p => p.id === id);
}

/**
 * The folder a conversation files under: its assigned project when that project
 * still exists, otherwise null — the chat is unfiled.
 */
export function conversationProjectId(index: WorkspaceIndex, conversationId: string): string | null {
  const assigned = index.tasks[conversationId]?.projectId;
  return assigned && findProject(index, assigned) ? assigned : null;
}

// Match task_workspace in workspace_ui.rs, including isolated worktrees.
export function effectiveFolder(index: WorkspaceIndex, conversationId: string | null, projectId: string | null) {
  const task = conversationId ? index.tasks[conversationId] : undefined;
  const path = task?.workspacePath?.trim();
  if (path) {
    const project = findProject(index, task?.projectId);
    const folder = path.split(/[\\/]/).filter(Boolean).pop() || path;
    // A thread in a worktree still belongs to its project.
    return project && project.path !== path ? { path, name: project.name, worktree: folder } : { path, name: folder, worktree: undefined };
  }
  if (task?.detached && !task.projectId) return undefined;
  return findProject(index, projectId);
}

/** Group conversations by their resolved folder; unfiled chats sit under `null`. */
export function groupByProject(index: WorkspaceIndex, conversations: Conversation[]): Map<string | null, Conversation[]> {
  const groups = new Map<string | null, Conversation[]>();
  const unfiled: Conversation[] = [];
  groups.set(null, unfiled);
  for (const project of allProjects(index)) groups.set(project.id, []);
  for (const conversation of conversations) {
    const id = index.tasks[conversation.id]?.projectId;
    // The buckets already index registered projects. Orphaned IDs stay unfiled.
    const bucket = id ? groups.get(id) : undefined;
    (bucket ?? unfiled).push(conversation);
  }
  return groups;
}

/** Record that a project was just used. Times always increase, so the order holds. */
export function touchWorkspaceProject(index: WorkspaceIndex, id: string | null | undefined): WorkspaceIndex {
  if (!id || !findProject(index, id)) return index;
  const prevMax = Object.values(index.projectUsedAt ?? {}).reduce((max, t) => Math.max(max, t), 0);
  const nextTime = Math.max(Date.now(), prevMax + 1);
  return {
    ...index,
    lastProjectId: id,
    projectUsedAt: { ...(index.projectUsedAt ?? {}), [id]: nextTime },
  };
}
