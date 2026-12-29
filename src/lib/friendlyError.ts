/** Provider and tool failures arrive as diagnostics. Say what happened first and
 * keep the original wording available as detail. */
export interface FriendlyError { summary: string; detail?: string }

const RESPONSE_ERRORS: [RegExp, string][] = [
  [/^Unauthorized\b/i, 'The provider rejected this account. Check its API key or sign in again.'],
  [/^Provider rate limit or quota was exceeded/i, 'The provider’s rate limit or quota was reached. Wait a moment, then try again.'],
  [/^Could not reach provider/i, 'Could not reach the provider. Check your connection and the provider’s base URL.'],
];

export function friendlyResponseError(error: string): FriendlyError {
  const match = RESPONSE_ERRORS.find(([pattern]) => pattern.test(error.trim()));
  return match ? { summary: match[1], detail: error.trim() } : { summary: error };
}

const TOOL_ERRORS: [RegExp, string][] = [
  [/^Not a directory(?: \(os error \d+\))?\.?$/, 'This path is a file, not a folder.'],
  [/^No such file or directory(?: \(os error \d+\))?\.?$/, 'This file or folder does not exist.'],
  [/^Is a directory(?: \(os error \d+\))?\.?$/, 'This path is a folder, not a file.'],
  [/^Permission denied(?: \(os error \d+\))?\.?$/, 'The operating system denied access to this path.'],
  [/^See artifact\.$/, 'The full output is saved below.'],
  [/^The report contains test or runner failures/, 'Some checks failed.'],
  [/^The command exited unsuccessfully\. Inspect the report/, 'The command failed before it produced a passing report.'],
  [/^Process is unknown or its completed record expired\.$/, 'This process is no longer available.'],
];

/** Older transcripts stored raw operating system errors. */
export function friendlyToolError(error: string): string {
  const text = error.trim();
  const exit = text.match(/^Process exited with (?:status exit status: |code )(\d+)\.$/);
  if (exit) return `Exited with code ${exit[1]}.`;
  return TOOL_ERRORS.find(([pattern]) => pattern.test(text))?.[1] ?? error;
}

/** Written for the model when it resumes; it says nothing to a person. */
export function isModelInstruction(item: string): boolean {
  return /^Continue unfinished work from the recorded outcomes;/.test(item)
    || /^Review operation \S+ \([^)]*\) before retrying;/.test(item);
}
