import { confirm } from '@tauri-apps/plugin-dialog';
import { appSettings } from './appSettings';
import type { ThreadStep } from './types';

/** Asks before a thread leaves its place, when General settings say so. */
export async function mayMove(kind: ThreadStep['kind'], title: string, count = 1): Promise<boolean> {
  const { askArchive, askUnpin, askTrash } = appSettings();
  const what = count === 1 ? `“${title}”` : `${count} threads`;
  const ask = (text: string, label: string) => confirm(text, { title: `${label}?`, okLabel: label }).catch(() => true);
  if (askArchive && kind === 'archive') return ask(`Archive ${what}? You can bring ${count === 1 ? 'it' : 'them'} back in Settings, Archive.`, 'Archive');
  if (askUnpin && kind === 'unpin') return ask(`Unpin ${what}?`, 'Unpin');
  if (askTrash && kind === 'trash') return ask(`Move ${what} to Trash? You can restore ${count === 1 ? 'it' : 'them'} in Settings.`, 'Move to Trash');
  return true;
}
