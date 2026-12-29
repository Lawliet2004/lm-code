const key = 'lmcode:lightweight-startup';

export function lightweightStartup() {
  try { return localStorage.getItem(key) === 'true'; }
  catch { return false; }
}

export function saveLightweightStartup(enabled: boolean) {
  localStorage.setItem(key, String(enabled));
}
