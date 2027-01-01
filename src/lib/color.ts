/* Reading the colors other programs write into their theme files. */

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const hex = (channels: readonly number[]) => `#${channels.map(value => Math.round(clamp(value) * 255).toString(16).padStart(2, '0')).join('')}`;
export interface Rgba { r: number; g: number; b: number; a: number }

/** OKLCH, the way T3 Code writes its colors. */
function oklch(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (value: number) => (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
  return [gamma(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S), gamma(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S), gamma(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S)];
}

/** `#rgb`, `#rrggbbaa`, `rgb()` and `oklch()`. Nothing for anything else. */
export function readColor(text: unknown): Rgba | null {
  if (typeof text !== 'string') return null;
  const value = text.trim().toLowerCase();
  const short = /^#([0-9a-f]{3,4})$/.exec(value);
  const long = short ? [...short[1]].map(digit => digit + digit).join('') : /^#([0-9a-f]{6}(?:[0-9a-f]{2})?)$/.exec(value)?.[1];
  if (long) return { r: parseInt(long.slice(0, 2), 16) / 255, g: parseInt(long.slice(2, 4), 16) / 255, b: parseInt(long.slice(4, 6), 16) / 255, a: long.length > 6 ? parseInt(long.slice(6), 16) / 255 : 1 };
  const call = /^(rgba?|oklch)\(([^()]*)\)$/.exec(value);
  if (!call) return null;
  const parts = call[2].split(/[\s,/]+/).filter(Boolean);
  const number = (part: string | undefined, whole: number) => (part === undefined ? NaN : part === 'none' ? 0 : part.endsWith('%') ? (parseFloat(part) / 100) * whole : parseFloat(part));
  const alpha = parts[3] === undefined ? 1 : clamp(number(parts[3], 1));
  const [r, g, b] = call[1] === 'oklch' ? oklch(clamp(number(parts[0], 1)), Math.max(0, number(parts[1], 0.4)), number(parts[2]?.replace('deg', ''), 360)) : [0, 1, 2].map(at => number(parts[at], 255) / 255);
  return [r, g, b, alpha].every(Number.isFinite) ? { r: clamp(r), g: clamp(g), b: clamp(b), a: alpha } : null;
}
/** The color as it looks on a background, without transparency. */
export function flatten(color: Rgba, over: Rgba = { r: 1, g: 1, b: 1, a: 1 }): string {
  const mix = (front: number, back: number) => front * color.a + back * (1 - color.a);
  return hex([mix(color.r, over.r), mix(color.g, over.g), mix(color.b, over.b)]);
}
export const isDark = (color: Rgba) => 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b < 0.45;
