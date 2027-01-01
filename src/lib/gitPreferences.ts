export interface GitUiPreferences {
  diffLayout: 'unified' | 'split';
  stashIncludeUntracked: boolean;
  /** Check remotes in the background so incoming commits show up. */
  autoFetch: boolean;
  /** Move a clean default branch along with its remote. */
  autoPull: boolean;
  /** How drafts for commits and pull requests are written. */
  commitInstructions: string;
  pullInstructions: string;
  /** How pull requests are merged when the host allows it. Empty: as the host does. */
  mergeMethod: '' | 'squash' | 'merge' | 'rebase';
  /** Leaves coding agents out of the credits of a squashed commit on GitHub. */
  withoutAgents: boolean;
}

const GIT_PREFS_KEY = 'lmcode-git-prefs';

export function readGitPreferences(): GitUiPreferences {
  let saved: Partial<GitUiPreferences> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(GIT_PREFS_KEY) ?? '{}') as Partial<GitUiPreferences> | null) ?? {};
  } catch {
    // Unreadable preferences mean defaults.
  }
  return {
    diffLayout: saved.diffLayout === 'split' ? 'split' : 'unified',
    stashIncludeUntracked: saved.stashIncludeUntracked !== false,
    autoFetch: saved.autoFetch !== false,
    autoPull: saved.autoPull === true,
    commitInstructions: typeof saved.commitInstructions === 'string' ? saved.commitInstructions.slice(0, 2000) : '',
    pullInstructions: typeof saved.pullInstructions === 'string' ? saved.pullInstructions.slice(0, 2000) : '',
    mergeMethod: saved.mergeMethod === 'squash' || saved.mergeMethod === 'merge' || saved.mergeMethod === 'rebase' ? saved.mergeMethod : '',
    withoutAgents: saved.withoutAgents === true,
  };
}

export function saveGitPreferences(prefs: Partial<GitUiPreferences>) {
  try {
    localStorage.setItem(GIT_PREFS_KEY, JSON.stringify({ ...readGitPreferences(), ...prefs }));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}
