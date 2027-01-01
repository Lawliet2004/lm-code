/** Messages of the browser, for the time when this page is closed. They need
 * HTTPS, and on an iPhone the page has to be on the Home Screen. */
type Ask = <T>(path: string, body?: object) => Promise<T>;

export const possible = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
/** An iPhone offers them only to pages that were added to the Home Screen. */
export const needsHomeScreen = () => window.isSecureContext && !('PushManager' in window) && /iPhone|iPad/.test(navigator.userAgent);

export async function on(): Promise<boolean> {
  if (!possible() || Notification.permission !== 'granted') return false;
  const known = await navigator.serviceWorker.getRegistration('/');
  return !!await known?.pushManager.getSubscription();
}
function bytes(text: string) {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
  return Uint8Array.from(plain, letter => letter.charCodeAt(0));
}
export async function turn(want: boolean, ask: Ask) {
  if (!want) {
    const known = await navigator.serviceWorker.getRegistration('/');
    await (await known?.pushManager.getSubscription())?.unsubscribe();
    await ask('/api/push', { on: false });
    return;
  }
  // The browser asks only right after a tap, so this comes first.
  if (await Notification.requestPermission() !== 'granted') throw new Error('This browser does not allow messages from this page. Its settings can change that.');
  await navigator.serviceWorker.register('/messages.js');
  const [{ key }, worker] = await Promise.all([ask<{ key: string }>('/api/push'), navigator.serviceWorker.ready]);
  // One that was made for another computer or key cannot be used.
  await (await worker.pushManager.getSubscription())?.unsubscribe();
  const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  await ask('/api/push', made.toJSON());
}
