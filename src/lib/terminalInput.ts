import { invoke } from '@tauri-apps/api/core';

// Background PTY writes can complete out of order. Serialize per terminal.
const pending = new Map<string, Promise<void>>();

export function terminalInput(id: string, data: string): Promise<void> {
  const write = () => invoke<void>('terminal_input', { id, data });
  const previous = pending.get(id);
  const next = previous ? previous.then(write, write) : write();
  pending.set(id, next);
  const release = () => {
    if (pending.get(id) === next) pending.delete(id);
  };
  void next.then(release, release);
  return next;
}
