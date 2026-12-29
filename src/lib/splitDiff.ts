/** Split `git diff` output into one unified diff per file. */
export function splitDiffByFile(diff: string): { path: string; diff: string }[] {
  return diff.split(/^(?=diff --git )/m).filter(part => part.startsWith('diff --git ')).map(part => {
    // `+++` names the new file; a deletion only has a real path after `---`.
    const hunkAt = part.indexOf('\n@@');
    const header = hunkAt >= 0 ? part.slice(0, hunkAt) : part;
    const path = header.match(/^\+\+\+ "?b\/(.+?)"?\s*$/m)?.[1]
      ?? header.match(/^--- "?a\/(.+?)"?\s*$/m)?.[1]
      ?? header.match(/^rename to (.+)$/m)?.[1]
      ?? header.match(/^diff --git .* "?b\/(.+?)"?\s*$/m)?.[1] ?? 'Unknown file';
    return { path, diff: part };
  });
}
