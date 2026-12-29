import { createPortal } from 'react-dom';
import { Clock3, Laptop, Pause, SquareDashed } from 'lucide-react';
import type { queueStatus } from '../lib/queueStatus';
import type { loadProjectSettingsMap } from '../lib/projectSettings';
import { historyTitle } from '../lib/threadTitle';
import type { Conversation, Project } from '../lib/types';
import { ProjectIconBadge } from './ProjectIconBadge';
import { ProviderIcon } from '../settings/providers/ProviderIcon';

type Queue = NonNullable<ReturnType<typeof queueStatus>>;
type Position = { left: number; top: number };

/** Messages waiting in a thread. The row's description has the same words. */
export function QueueBadge({ queue }: { queue: Queue }) {
  const Icon = queue.paused ? Pause : Clock3;
  return <span className="thread-queue" data-paused={queue.paused || undefined} title={queue.label} aria-hidden="true">
    <Icon size={11} />{queue.count}
  </span>;
}

export function FolderHoverPreview({ at, project, count }: { at: Position; project?: Project; count: number }) {
  if (!project) return null;
  return createPortal(
    <div id="folder-preview" role="tooltip" className="conversation-hover-preview" style={{ left: at.left, top: at.top }}>
      <div className="conversation-hover-title">{project.name}</div>
      <div className="conversation-hover-meta">{count} {count === 1 ? 'thread' : 'threads'}</div>
      {project.path && <div className="conversation-hover-project">{project.path}</div>}
    </div>, document.body,
  );
}

export function ThreadHoverPreview({ at, thread, project, icons, host, agentOf, queue }: {
  at: Position;
  thread?: Conversation;
  project?: Project;
  icons: ReturnType<typeof loadProjectSettingsMap>;
  host?: string | null;
  agentOf: (thread: Conversation) => { driver: string; label: string };
  queue: Queue | null;
}) {
  if (!thread) return null;
  const agent = agentOf(thread);
  return createPortal(
    <div id={`conversation-hover-preview-${thread.id}`} className="conversation-hover-preview" role="tooltip" style={{ left: at.left, top: at.top }}>
      <div className="conversation-hover-title">{historyTitle(thread.title)}</div>
      <div className="conversation-hover-row">
        {project ? <ProjectIconBadge projectId={project.id} name={project.name} config={icons[project.id]?.icon} size="xs" />
          : <SquareDashed size={16} aria-hidden="true" />}
        <span>{project?.name ?? 'No project'}</span>
      </div>
      {host && <div className="conversation-hover-row"><Laptop size={14} aria-hidden="true" /><span>{host}</span></div>}
      <div className="conversation-hover-row"><ProviderIcon driver={agent.driver} size={15} /><span>{agent.label}</span></div>
      {queue && <div className="conversation-hover-row">
        {queue.paused ? <Pause size={14} aria-hidden="true" /> : <Clock3 size={14} aria-hidden="true" />}<span>{queue.label}</span>
      </div>}
    </div>, document.body,
  );
}
