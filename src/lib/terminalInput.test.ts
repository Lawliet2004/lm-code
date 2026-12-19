import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { terminalInput } from './terminalInput';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('keeps keystrokes ordered across failed writes without blocking other terminals', async () => {
  let reject!: (reason: Error) => void;
  vi.mocked(invoke).mockResolvedValue(undefined).mockImplementationOnce(
    () => new Promise((_, fail) => { reject = fail; }),
  );
  const first = terminalInput('one', 'a');
  const second = terminalInput('one', 'b');
  await terminalInput('two', 'c');
  expect(invoke).toHaveBeenCalledTimes(2);
  reject(new Error('closed'));
  await expect(first).rejects.toThrow('closed');
  await second;
  expect(invoke).toHaveBeenLastCalledWith('terminal_input', { id: 'one', data: 'b' });
});
