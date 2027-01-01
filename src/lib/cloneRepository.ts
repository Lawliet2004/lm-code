const REQUEST = 'lmcode-clone-repository';
/** Any view can ask for the clone dialog. The main window shows it. */
export const requestClone = (url = '') => { window.dispatchEvent(new CustomEvent(REQUEST, { detail: url })); };
export function onCloneRequested(open: (url: string) => void) {
  const listener = (event: Event) => open(String((event as CustomEvent).detail ?? ''));
  window.addEventListener(REQUEST, listener);
  return () => window.removeEventListener(REQUEST, listener);
}
