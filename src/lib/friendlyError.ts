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
  [/^Tool schema is deferred or unavailable\./, 'The model asked for a tool it had not loaded yet.'],
  [/^(?:That tool is not authorized in this turn|This tool is unavailable for this turn)/, 'This tool is not available in this thread.'],
  [/^The text to replace was not found\./, 'The text to replace was not found in the file.'],
  [/^The user denied this (?:tool request|action)\./, 'You denied this request.'],
  [/^Read '.+' first \(or supply expected_sha256/, 'The file has to be read before it can be changed.'],
  [/^File hash changed\./, 'The file changed after it was read, so nothing was edited.'],
  [/^Directory tree changed since list_tree\./, 'The folder changed after it was listed, so nothing was done.'],
  [/^Each old_text must occur exactly once/, 'The text to replace appears more than once in the file.'],
  [/^Use a relative workspace path/, 'This path cannot be used in the project.'],
  [/^Workspace has pending transaction\(s\)/, 'An earlier change was interrupted and has to be recovered first.'],
  [/^(?:Tool arguments (?:are|must)|Malformed tool call|Tool call (?:has|exceeds|identity)|Unsupported tool call type|Model tool arguments)/,
    'The model’s request arrived incomplete, so nothing ran.'],
  [/^(?:end_line must be|start_line is|max_depth must|max_symbols_per_file must|transaction_id must|Use the 64-character SHA-256)/,
    'The model asked for something this tool does not accept.'],
];

/** A row has room for one sentence. Advice for the model stays in the details. */
export function shortToolError(error: string): string {
  const line = friendlyToolError(error).split('\n', 1)[0].trim();
  const sentence = /^.{12,}?[.!?](?=\s+[A-Z])/.exec(line)?.[0];
  return sentence ?? line;
}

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
