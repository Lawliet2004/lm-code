import { FolderGit2, GitBranch, Laptop } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { GIT_BRANCH_CHANGED_EVENT, notifyGitBranchChanged } from '../lib/gitEvents';
import { plannedPlace, rememberRepository, setPlace, useNewThreadPlace } from '../lib/newThreadPlace';
import { useThreadSettings } from '../lib/threadSettings';
import type { GitReview } from '../lib/types';
import { Select, type SelectOption } from './ui/Select';

type Mode = 'current' | 'worktree' | 'join';
const MODES: SelectOption<Mode>[] = [
  { value: 'current', label: 'Current checkout', hint: 'Works in the project folder', icon: <Laptop size={14} /> },
  { value: 'worktree', label: 'New worktree', hint: 'Works in its own copy, on a new branch', icon: <FolderGit2 size={14} /> },
];

/** Where the thread that is about to start works: the project folder or a worktree. */
export function WorkspaceChoice({ placeKey, projectId, root, disabled, onError, after }: {
  placeKey: string; projectId: string; root: string; disabled?: boolean; onError?: (message: string) => void;
  /** What only makes sense where worktrees do. */
  after?: ReactNode;
}) {
  // Read again when the settings change.
  useThreadSettings();
  useNewThreadPlace(placeKey);
  const place = plannedPlace(placeKey, projectId);
  const [git, setGit] = useState<Pick<GitReview, 'branch' | 'branches'> | null>(null);
  const [switching, setSwitching] = useState(false);

  const read = useCallback(async () => {
    try {
      const { repository, branch, branches } = await api.workspaceGitAction<GitReview>(root, { action: 'branchInfo' });
      rememberRepository(root, repository !== false);
      if (repository === false) return null;
      return { branch: branch?.trim() ?? '', branches: branches ?? [] };
    } catch {
      rememberRepository(root, false);
      return null;
    }
  }, [root]);
  useEffect(() => {
    if (!nativeAvailable || !api.workspaceGitAction) return;
    let latest = 0;
    setGit(null);
    // A slow answer must not replace a newer one.
    const refresh = () => { const id = ++latest; void read().then(next => { if (id === latest) setGit(next); }); };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(GIT_BRANCH_CHANGED_EVENT, refresh);
    return () => {
      latest++;
      window.removeEventListener('focus', refresh);
      window.removeEventListener(GIT_BRANCH_CHANGED_EVENT, refresh);
    };
  }, [read]);

  const branch = git?.branch ?? '';
  const branches = useMemo((): SelectOption[] => {
    const names = git?.branches ?? [];
    return [...(branch ? [branch] : []), ...names.filter(name => name !== branch)]
      .map(name => ({ value: name, label: name, hint: name === branch ? 'Checked out now' : undefined, icon: <GitBranch size={13} /> }));
  }, [git, branch]);
  // A folder without a repository, or without a commit, has only one place to work.
  if (!git || (!branch && !branches.length)) return null;

  async function checkOut(name: string) {
    setSwitching(true);
    try {
      await api.workspaceGit(name, root);
      notifyGitBranchChanged();
    } catch (error) {
      onError?.(errorMessage(error));
    } finally {
      setSwitching(false);
    }
  }
  const { join } = place;
  const worktree = place.mode === 'worktree';
  const modes = join ? [...MODES, { value: 'join' as const, label: join.branch, hint: 'In the worktree of the other thread, with the same files', icon: <FolderGit2 size={14} /> }] : MODES;
  const base = worktree && place.base ? place.base : branch;
  return <span className="workspace-choice" data-unanswered={place.mode === 'ask' || undefined}>
    {after}
    <Select label="Where this thread works" value={join ? 'join' : place.mode as Mode} options={modes} disabled={disabled} placeholder="Choose where to work"
      onChange={mode => { if (mode !== 'join') setPlace(placeKey, { mode, ...(mode === 'worktree' && place.base && { base: place.base }) }); }} />
    {!join && <Select label={worktree ? 'Start the worktree from' : 'Branch'} value={base} options={branches} disabled={disabled || switching}
      searchable={branches.length > 8} placeholder="Detached"
      onChange={name => { if (worktree) setPlace(placeKey, { mode: 'worktree', base: name }); else void checkOut(name); }} />}
  </span>;
}
