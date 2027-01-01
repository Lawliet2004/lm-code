/* Which fonts are here. Browsers do not list them, but a missing one is as wide as its stand-in. */

const TEXT = ['Inter', 'Geist', 'SF Pro Text', 'Segoe UI', 'Segoe UI Variable Text', 'Helvetica Neue', 'Roboto', 'Open Sans', 'Noto Sans', 'Source Sans 3', 'Lato', 'Ubuntu', 'Cantarell', 'Adwaita Sans', 'Fira Sans', 'Work Sans', 'Nunito', 'Atkinson Hyperlegible', 'Atkinson Hyperlegible Next', 'OpenDyslexic', 'Lexend', 'Verdana', 'Georgia', 'Charter', 'Literata', 'Merriweather', 'Source Serif 4', 'Noto Serif', 'Iowan Old Style', 'New York'];
const CODE = ['Fira Code', 'Cascadia Code', 'Cascadia Mono', 'Geist Mono', 'SF Mono', 'Menlo', 'Monaco', 'Consolas', 'Source Code Pro', 'Hack', 'Iosevka', 'Inconsolata', 'IBM Plex Mono', 'Ubuntu Mono', 'Ubuntu Sans Mono', 'DejaVu Sans Mono', 'Liberation Mono', 'Noto Sans Mono', 'Roboto Mono', 'Adwaita Mono', 'Commit Mono', 'Monaspace Neon', 'Berkeley Mono', 'MonoLisa', 'Operator Mono', 'Victor Mono', 'Space Mono', 'Anonymous Pro', 'FiraCode Nerd Font', 'JetBrainsMono Nerd Font', 'Hack Nerd Font', 'MesloLGS NF', 'Maple Mono', 'Recursive Mono Casual Static'];

const known = new Map<string, boolean>();
let canvas: CanvasRenderingContext2D | null | undefined;
export function fontInstalled(name: string): boolean {
  let found = known.get(name);
  if (found !== undefined) return found;
  canvas ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext?.('2d') ?? null;
  if (!canvas) return false;
  const paint = canvas;
  const width = (family: string) => { paint.font = `72px ${family}`; return paint.measureText('mmMWli10O@&giQ').width; };
  // It counts as here when it changes the width of at least one very different stand-in.
  found = ['monospace', 'serif', 'sans-serif'].some(other => Math.abs(width(`"${name}", ${other}`) - width(other)) > 0.5);
  known.set(name, found);
  return found;
}
export const installedFonts = (kind: 'text' | 'code'): string[] => (kind === 'code' ? CODE : [...TEXT, ...CODE]).filter(fontInstalled).sort((a, b) => a.localeCompare(b));
