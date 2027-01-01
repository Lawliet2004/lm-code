export const CSS_LIMIT = 64 * 1024;

/** Why a style sheet is refused. A theme file from somebody else must not call home. */
export function cssProblem(css: string): string | null {
  if (css.length > CSS_LIMIT) return 'Use at most 64 KB.';
  const code = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  const bare = code.replace(/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g, '""');
  // An escape can spell `url` in a way no search finds.
  if (bare.includes('\\')) return 'A backslash is only allowed inside quotes.';
  if (/@import\b/i.test(bare)) return 'It cannot load another file with @import.';
  if (/\b(?:-webkit-)?image-set\s*\(|\bsrc\s*\(/i.test(bare)) return 'It cannot load files with image-set() or src().';
  for (const [, , target] of code.matchAll(/\burl\s*\(\s*(["']?)([^"')]*)/gi)) if (!/^\s*(?:data:|#)/i.test(target)) return 'Pictures and fonts have to be inside the file, as url(data:…).';
  return null;
}

const ID = 'lmcode-custom-css';
/** Applies it after everything else. Nothing is applied when there is a problem. */
export function applyCustomCss(css: string) {
  const usable = css.trim() && !cssProblem(css) ? css : '';
  const old = document.getElementById(ID);
  if (!usable) { old?.remove(); return; }
  if (old) { if (old.textContent !== usable) old.textContent = usable; return; }
  const style = document.createElement('style');
  style.id = ID;
  style.textContent = usable;
  document.head.append(style);
}
