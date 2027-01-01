import { openUrl } from '@tauri-apps/plugin-opener';
import { errorMessage, nativeAvailable } from './api';
import { browserSettings } from './browserSettings';

/** Sends a link to the system browser when that is what the user chose. */
export function openedOutside(url: string, onError: (message: string) => void): boolean {
  if (browserSettings().links !== 'system' || !/^https?:/i.test(url)) return false;
  if (nativeAvailable) void openUrl(url).catch(e => onError(errorMessage(e)));
  else window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}
