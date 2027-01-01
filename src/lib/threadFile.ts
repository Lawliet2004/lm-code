import { open } from '@tauri-apps/plugin-dialog';

/** A thread on its way to another computer, or one that came from there. */
export type ThreadFileTask = { kind: 'save'; id: string; title: string; project: boolean } | { kind: 'open'; path: string };
export const isThreadFile = (path: string) => /\.lmthread$/i.test(path);

/** Asks for a thread file. Nothing comes back when the person changes their mind. */
export async function chooseThreadFile(): Promise<string | null> {
  const path = await open({ title: 'Open a thread from another computer', multiple: false, filters: [{ name: 'LM Code thread', extensions: ['lmthread', 'json'] }] });
  return typeof path === 'string' ? path : null;
}
