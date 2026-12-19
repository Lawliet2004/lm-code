export const GIT_BRANCH_CHANGED_EVENT = 'lmcode:git-branch-changed';

/** Notify listeners (such as the home composer footer) that the active Git branch changed. */
export function notifyGitBranchChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(GIT_BRANCH_CHANGED_EVENT));
  }
}
