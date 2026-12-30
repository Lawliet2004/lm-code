import { expect, it } from 'vitest';
import { friendlyResponseError, friendlyToolError, isModelInstruction } from './friendlyError';

it('explains stored operating system errors without their codes', () => {
  expect(friendlyToolError('Not a directory (os error 20)')).toBe('This path is a file, not a folder.');
  expect(friendlyToolError('No such file or directory (os error 2)')).toBe('This file or folder does not exist.');
  expect(friendlyToolError('Process exited with status exit status: 127.')).toBe('Exited with code 127.');
  expect(friendlyToolError('Process exited with code 1.')).toBe('Exited with code 1.');
});
it('leaves specific failures untouched', () => {
  const specific = 'src/a.ts changed between search pages.';
  expect(friendlyToolError(specific)).toBe(specific);
  expect(friendlyResponseError(specific)).toEqual({ summary: specific });
});
it('keeps the provider diagnostic as detail', () => {
  const raw = 'Unauthorized. (request id: abc)';
  expect(friendlyResponseError(raw)).toEqual({ summary: expect.stringContaining('API key'), detail: raw });
});
it('recognizes only the instructions the app writes for the model', () => {
  expect(isModelInstruction('Review operation call_1 (command) before retrying; its outcome may be unknown.')).toBe(true);
  expect(isModelInstruction('Review the release notes')).toBe(false);
});
it('does not show people advice that was written for the model', () => {
  expect(friendlyToolError("Read 'src/a.ts' first (or supply expected_sha256 from a fresh read) before editing.")).toBe('The file has to be read before it can be changed.');
  expect(friendlyToolError('File hash changed. Read the current file or file_info and retry; no project files were changed.')).toBe('The file changed after it was read, so nothing was edited.');
  expect(friendlyToolError('Tool arguments are not valid JSON. The generation may have been truncated; unfinished tool calls are not executed.')).toBe('The model’s request arrived incomplete, so nothing ran.');
});
