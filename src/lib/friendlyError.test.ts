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
