const STORED = 'lmcode.issueSource.v1';
function stored(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(STORED) ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
/** The tracker last chosen for a project. Without one, the repository's own issues are shown. */
export function readIssueSource(root?: string) {
  const id = root ? stored()[root] : undefined;
  return typeof id === 'string' && id ? id : undefined;
}
export function saveIssueSource(root: string, id?: string) {
  const all = stored();
  if (id) all[root] = id;
  else delete all[root];
  try { localStorage.setItem(STORED, JSON.stringify(all)); } catch { /* This view keeps it. */ }
}
