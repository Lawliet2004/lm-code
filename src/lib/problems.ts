import { invoke, isTauri } from '@tauri-apps/api/core';

/** Observers that need another frame are not a problem, and browsers report them as one. */
const HARMLESS = /ResizeObserver loop/;
const LIMIT = 40;
const seen = new Set<string>();

/** Writes an error of the interface into the log Diagnostics shows. Each one
 * once, so a broken row cannot fill the file. */
export function reportProblem(where: string, error: unknown, stack = '') {
  const said = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error);
  const text = `${where}: ${said}${stack}`.slice(0, 4000);
  if (!isTauri() || seen.size >= LIMIT || seen.has(text) || HARMLESS.test(text)) return;
  seen.add(text);
  void invoke('diagnostics_report', { message: text }).catch(() => {});
}
export function watchProblems() {
  window.addEventListener('error', event => reportProblem('Error', event.error ?? event.message));
  window.addEventListener('unhandledrejection', event => {
    console.error('Unhandled promise rejection:', event.reason);
    reportProblem('Unhandled rejection', event.reason);
  });
}
