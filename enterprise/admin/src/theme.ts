export type Theme = 'system' | 'light' | 'dark';
const KEY = 'lmcode-console-theme';
const dark = window.matchMedia?.('(prefers-color-scheme: dark)');

export function savedTheme(): Theme {
  try { return (localStorage.getItem(KEY) as Theme | null) ?? 'system'; } catch { return 'system'; }
}
export function applyTheme(theme: Theme = savedTheme()) {
  try { localStorage.setItem(KEY, theme); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme === 'system' ? (dark?.matches ? 'dark' : 'light') : theme;
}
dark?.addEventListener('change', () => { if (savedTheme() === 'system') applyTheme('system'); });
