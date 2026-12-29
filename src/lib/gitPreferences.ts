export interface GitUiPreferences {
  diffLayout: 'unified' | 'split';
  stashIncludeUntracked: boolean;
  /** Check remotes in the background so incoming commits show up. */
  autoFetch: boolean;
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
  };
}

export function saveGitPreferences(prefs: GitUiPreferences) {
  try {
    localStorage.setItem(GIT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}
