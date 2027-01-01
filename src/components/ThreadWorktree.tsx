import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, FolderGit2, FolderOpen, MessageSquarePlus } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { notifyGitBranchChanged } from '../lib/gitEvents';
import { setupCommand } from '../lib/newThreadPlace';
import { historyTitle } from '../lib/threadTitle';
import type { ThreadWorktree as Worktree, WorkspaceIndex } from '../lib/types';
import { ConfirmButton } from './ui/ConfirmButton';
import './ThreadWorktree.css';

type Earlier = NonNullable<Awaited<ReturnType<typeof api.conversationWorktree>>>;

/** The worktree of the open thread, and the way into one and back. */
export function ThreadWorktree({ conversationId, title, projectPath, busy, onWorkspaceIndex, onNewThread }: {
  conversationId: string; title: string;
  /** The project's own folder, wherever the thread works. */
  projectPath?: string; busy: boolean; onWorkspaceIndex: (index: WorkspaceIndex) => void;
  /** Starts another thread in the same worktree. */
  onNewThread?: (branch: string) => void;
}) {
  const [worktree, setWorktree] = useState<Worktree | null>(null);
  /** One made by the agent's own tool. Those are left through the same tool. */
  const [earlier, setEarlier] = useState<Earlier | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /** Set when removing would lose files. */
  const [unsaved, setUnsaved] = useState('');
  const current = useRef(conversationId);
  current.current = conversationId;

  const read = useCallback(async () => {
    const [mine, old] = await Promise.all([
      api.threadWorktree?.(conversationId).catch(() => null) ?? null,
      api.conversationWorktree?.(conversationId).catch(() => null) ?? null,
    ]);
    if (current.current !== conversationId) return;
    setWorktree(mine); setEarlier(mine ? null : old); setLoaded(true);
  }, [conversationId]);
  useEffect(() => {
    setLoaded(false); setError(''); setNotice(''); setUnsaved('');
    if (nativeAvailable) void read();
  }, [read]);

  async function run(text: string, task: () => Promise<WorkspaceIndex | void>, failed?: (message: string) => boolean) {
    setWorking(text); setError(''); setNotice(''); setUnsaved('');
    try {
      const index = await task();
      if (index) onWorkspaceIndex(index);
      notifyGitBranchChanged();
    } catch (e) {
      const message = errorMessage(e);
      if (current.current === conversationId && !failed?.(message)) setError(message);
    } finally {
      if (current.current === conversationId) { setWorking(''); await read(); }
    }
  }
  const start = () => run('Creating a worktree…', async () => {
    const made = await api.startThreadWorktree(conversationId, { message: title, setup: projectPath && setupCommand(projectPath) });
    if (made.warning) setNotice(made.warning);
    return made.workspace;
  });
  const leave = (remove: boolean, force = false) => run(remove ? 'Removing the worktree…' : 'Going back…',
    () => api.leaveThreadWorktree(conversationId, remove, force),
    message => { const lost = remove && !force && message.includes('Commit or discard'); if (lost) setUnsaved(message); return lost; });
  const leaveEarlier = (action: 'keep' | 'remove') => run(action === 'keep' ? 'Going back…' : 'Removing the worktree…', async () => {
    await api.exitConversationWorktree(conversationId, action);
    return api.workspaceIndex();
  });

  if (!loaded) return null;
  const place = worktree ?? earlier;
  const guest = !!worktree?.owner;
  const locked = busy || !!working;
  return <div className="thread-details-section thread-worktree">
    <div className="thread-details-section-head"><span><FolderGit2 size={13} aria-hidden="true" /> Worktree</span></div>
    {place ? <>
      <div className="thread-worktree-place">
        <span title={place.path}>{worktree ? worktree.resting ? 'Cleaned up. It comes back with the next message.' : guest ? `Shared with “${historyTitle(worktree.owner!)}”`
          : worktree.guests ? `A copy of the project, shared with ${worktree.guests} other ${worktree.guests === 1 ? 'thread' : 'threads'}` : `A copy of the project, from ${worktree.base}` : 'Made by the agent'}</span>
        <button type="button" className="icon-button" aria-label="Copy worktree folder" title={`Copy ${place.path}`}
          onClick={() => void navigator.clipboard?.writeText(place.path).then(() => setNotice('Folder copied.'), () => setError('Could not copy the folder.'))}><Copy size={13} /></button>
        <button type="button" className="icon-button" aria-label="Show worktree folder" title="Show folder" disabled={worktree?.resting}
          onClick={() => void api.openWorkspacePath(worktree?.folder ?? place.path, worktree?.folder ?? place.path).catch(e => setError(errorMessage(e)))}><FolderOpen size={13} /></button>
      </div>
      {unsaved ? <div className="thread-details-revert-confirm" role="alert">
        <span>{unsaved.replace(/ Commit or discard them first\.$/, '')} Removing the worktree deletes that work. The branch and its commits stay.</span>
        <div className="thread-details-inline-actions">
          <button type="button" className="secondary danger" disabled={locked} onClick={() => void leave(true, true)}>Delete and remove</button>
          <button type="button" className="secondary" onClick={() => setUnsaved('')}>Keep it</button>
        </div>
      </div> : <div className="thread-details-inline-actions">
        <button type="button" className="secondary" disabled={locked} title="The thread works in the project folder again. The worktree and its branch stay."
          onClick={() => void (worktree ? leave(false) : leaveEarlier('keep'))}>Back to the project</button>
        {guest ? <button type="button" className="secondary" disabled={locked} title="Goes on in a worktree of its own, from this branch." onClick={() => void start()}>Own worktree</button>
        : !worktree?.guests && <ConfirmButton label="Remove worktree" confirm="Remove its folder" disabled={locked} title="Goes back to the project folder and deletes the worktree. The branch stays."
          onConfirm={() => void (worktree ? leave(true) : leaveEarlier('remove'))} />}
      </div>}
      {worktree && onNewThread && <button type="button" className="thread-details-row-btn" onClick={() => onNewThread(worktree.branch)} title="A new thread that works on the same files and branch.">
        <MessageSquarePlus size={14} className="thread-details-icon" aria-hidden="true" />
        <span className="thread-details-label">New thread in this worktree</span>
      </button>}
    </> : <button type="button" className="thread-details-row-btn" disabled={locked} onClick={() => void start()}
      title="Continue in a separate copy of the project on a new branch. Uncommitted changes stay in the project folder.">
      <FolderGit2 size={14} className="thread-details-icon" aria-hidden="true" />
      <span className="thread-details-label">Continue in a new worktree</span>
    </button>}
    {working && <p className="thread-worktree-note" role="status">{working}</p>}
    {notice && !working && <p className="thread-worktree-note" role="status">{notice}</p>}
    {error && <p className="thread-worktree-note" role="alert">{error}</p>}
  </div>;
}
