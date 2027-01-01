import { api, nativeAvailable } from './api';
import { appSettings, type AppSettings } from './appSettings';

export type Occasion = 'done' | 'needed' | 'failed';
const SETTING: Record<Occasion, keyof Pick<AppSettings, 'notifyDone' | 'notifyNeeded' | 'notifyFailed'>> = { done: 'notifyDone', needed: 'notifyNeeded', failed: 'notifyFailed' };

/** Whether this happens where the person is looking. */
export function inView(shown: boolean): boolean {
  return shown && !document.hidden && document.hasFocus();
}

/** A short, plain line of an answer. */
export function plainText(markdown: string, limit = 160): string {
  const text = markdown.replace(/```[\s\S]*?(?:```|$)/g, ' ').split('\n').map(line => line.replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, '').replace(/[*_`~]{1,3}|\[([^\]]*)\]\([^)]*\)/g, '$1').trim())
    .filter(Boolean).slice(0, 3).join(' ');
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function beep() {
  try {
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    const context = new Context(), tone = context.createOscillator(), volume = context.createGain();
    tone.type = 'sine';
    tone.frequency.value = 660;
    volume.gain.setValueAtTime(0.04, context.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
    tone.connect(volume);
    volume.connect(context.destination);
    tone.onended = () => { void context.close().catch(() => {}); };
    tone.start();
    tone.stop(context.currentTime + 0.16);
  } catch { /* No sound device. */ }
}

/** Tells the person through the operating system, as their settings say. */
export function notify(occasion: Occasion, { title, body, text, thread, shown }: {
  title: string; body: string;
  /** What was answered. Only used when the settings allow it. */
  text?: string;
  /** Opened by a click on the notification. */
  thread?: string;
  /** The thread is the open one. */
  shown: boolean;
}): boolean {
  const settings = appSettings();
  const when = settings[SETTING[occasion]];
  if (when === 'never' || (when === 'away' && inView(shown))) return false;
  const preview = settings.notifyText && text ? plainText(text) : '';
  if (nativeAvailable) void api.showNotification?.(title, preview ? `${body}\n${preview}` : body, thread, occasion === 'needed').catch(() => {});
  if (settings.notifySound) beep();
  return true;
}
