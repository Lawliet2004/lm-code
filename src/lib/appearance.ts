import { applyCustomCss, CSS_LIMIT } from './customCss';
import { homeWallpapers, validWallpaperData, wallpaperUrl, type HomeWallpaper } from './homeWallpaper';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const accentColors = {
  ruby: { label: 'Ruby', light: '#b32841', dark: '#ff99a9', strongLight: '#911c31', strongDark: '#ffc1c8' },
  orange: { label: 'Orange', light: '#b04609', dark: '#ffac78', strongLight: '#903206', strongDark: '#ffccaa' },
  amber: { label: 'Amber', light: '#856012', dark: '#e1c080', strongLight: '#65480b', strongDark: '#f1d8a7' },
  gold: { label: 'Gold', light: '#7d6400', dark: '#f3d55c', strongLight: '#655000', strongDark: '#ffe899' },
  lime: { label: 'Lime', light: '#537213', dark: '#bddb77', strongLight: '#3a5504', strongDark: '#d5ef99' },
  forest: { label: 'Forest', light: '#356349', dark: '#afc9a0', strongLight: '#254e37', strongDark: '#c6dbb9' },
  jade: { label: 'Jade', light: '#08754e', dark: '#7cdcaf', strongLight: '#05593a', strongDark: '#a9eccd' },
  teal: { label: 'Teal', light: '#00736e', dark: '#71d9ce', strongLight: '#005651', strongDark: '#9bece2' },
  cyan: { label: 'Cyan', light: '#006d8d', dark: '#78d6f6', strongLight: '#00526e', strongDark: '#abe6fa' },
  blue: { label: 'Ocean', light: '#315f9c', dark: '#a0bff0', strongLight: '#234977', strongDark: '#c1d7f7' },
  cobalt: { label: 'Cobalt', light: '#2757ca', dark: '#9cbaff', strongLight: '#1741ac', strongDark: '#b9ccff' },
  iris: { label: 'Iris', light: '#5447c3', dark: '#b5adff', strongLight: '#3d30a4', strongDark: '#d2ccff' },
  violet: { label: 'Violet', light: '#70509b', dark: '#c9b0ed', strongLight: '#55387b', strongDark: '#dfccf7' },
  orchid: { label: 'Orchid', light: '#9b348e', dark: '#efa5e6', strongLight: '#76256c', strongDark: '#f7c6f2' },
  rose: { label: 'Rose', light: '#9a4561', dark: '#edafc3', strongLight: '#78334b', strongDark: '#f7ccda' },
  onyx: { label: 'Onyx', light: '#141417', dark: '#d4d4d8', strongLight: '#000000', strongDark: '#f4f4f5' },
} as const;

export const palettePresets = { classic: 'LM Code', graphite: 'Graphite', indigo: 'Indigo' } as const;
export const syntaxPresets = { auto: 'Match palette', lagoon: 'Lagoon', ember: 'Ember', bloom: 'Bloom', contrast: 'High contrast' } as const;
export const tintLevels = { auto: 'Default', off: 'Controls only', subtle: 'Subtle', rich: 'Rich' } as const;
export const glossLevels = { Paper: 0, Satin: 25, Glossy: 50, Glass: 100 } as const;
export const codeFonts = { jetbrains: 'JetBrains Mono', system: 'System mono', courier: 'Courier' } as const;
export const textFonts = { plex: 'IBM Plex Sans', system: 'System', serif: 'IBM Plex Serif' } as const;
export const contrastLevels = { soft: 'Soft', standard: 'Standard', high: 'High' } as const;
/** The name of a font on this computer. It goes into quotes, so quotes cannot be part of it. */
export const fontName = /^[\p{L}\p{N}][\p{L}\p{N} ._+-]{0,63}$/u;

export const colorGroups = [
  { label: 'Interface colors', colors: {
    '--background': 'Workspace', '--sidebar': 'Sidebar', '--surface': 'Panels', '--input': 'Inputs',
    '--text': 'Main text', '--secondary': 'Secondary text', '--border': 'Borders', '--accent': 'App color override',
  } },
  { label: 'Code frame', colors: {
    '--code-bg': 'Code background', '--code-fg': 'Plain code', '--code-header-bg': 'Code header',
    '--code-border': 'Code border', '--code-gutter': 'Line numbers',
  } },
  { label: 'Syntax highlighting', colors: {
    '--syn-keyword': 'Keywords', '--syn-string': 'Strings', '--syn-number': 'Numbers & literals',
    '--syn-comment': 'Comments', '--syn-function': 'Functions', '--syn-type': 'Types & built-ins',
    '--syn-attr': 'Attributes & variables', '--syn-meta': 'Tags & metadata', '--syn-link': 'Links',
  } },
  { label: 'File changes', colors: {
    '--diff-add-fg': 'Added text', '--diff-add-bg': 'Added lines', '--diff-add-mark': 'Added words', '--diff-add-edge': 'Addition marker',
    '--diff-del-fg': 'Deleted text', '--diff-del-bg': 'Deleted lines', '--diff-del-mark': 'Deleted words', '--diff-del-edge': 'Deletion marker',
  } },
  { label: 'Tool activity', colors: {
    '--cat-reasoning': 'Reasoning', '--cat-command': 'Commands', '--cat-web': 'Web searches',
    '--cat-read': 'File reads', '--cat-edit': 'File edits', '--cat-tool': 'Other tools',
  } },
] as const;

type ColorGroup = typeof colorGroups[number]['colors'];
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
export type PaletteToken = KeysOfUnion<ColorGroup>;
export type PaletteOverrides = Partial<Record<PaletteToken, string>>;
export type PalettePreset = keyof typeof palettePresets;
export const paletteTokens = colorGroups.flatMap(group => Object.keys(group.colors)) as PaletteToken[];
export const hexColor = /^#[0-9a-f]{6}$/i;

function normalizePalette(value: unknown): PaletteOverrides {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const colors: PaletteOverrides = {};
  for (const token of paletteTokens) {
    const color = input[token];
    if (typeof color === 'string' && hexColor.test(color)) colors[token] = color.toLowerCase();
  }
  return colors;
}

export interface AppearancePreferences {
  theme: ThemePreference;
  accent: keyof typeof accentColors;
  finish: 'paper' | 'glossy';
  glossiness: number;
  tint: keyof typeof tintLevels;
  thinking: 'ribbon' | 'pulse';
  syntax: keyof typeof syntaxPresets;
  /** One of `codeFonts`, or the name of a font on this computer. */
  codeFont: string;
  boldKeywords: boolean;
  italicComments: boolean;
  /** One of `textFonts`, or the name of a font on this computer. */
  chatFont: string;
  uiFont: string;
  /** Empty follows the chat. */
  promptFont: string;
  /** Empty follows the code. */
  terminalFont: string;
  chatFontSize: number;
  codeFontSize: number;
  /** 0 follows the code. */
  terminalFontSize: number;
  wrapCode: boolean;
  math: boolean;
  contrast: keyof typeof contrastLevels;
  customCss: string;
  cssOn: boolean;
  /** Another look at night. Its own colors are in `darkColors` either way. */
  darkLook: DarkLook | null;
  density: 'comfortable' | 'compact';
  chatWidth: 'standard' | 'wide' | 'full';
  motion: 'system' | 'reduced';
  motionSpeed: 'fast' | 'standard' | 'slow';
  palette: PalettePreset;
  homeWallpaper: HomeWallpaper;
  customWallpaper: string;
  lightColors: PaletteOverrides;
  darkColors: PaletteOverrides;
}

export type DarkLook = Pick<AppearancePreferences, 'palette' | 'accent' | 'tint' | 'syntax'>;
export const APPEARANCE_STORAGE_KEY = 'lmcode-appearance';
export const defaultAppearance: Readonly<AppearancePreferences> = {
  theme: 'light', accent: 'cobalt', chatFont: 'plex', chatFontSize: 16,
  finish: 'paper', glossiness: glossLevels.Paper, tint: 'auto', thinking: 'ribbon', syntax: 'auto', codeFont: 'jetbrains',
  boldKeywords: false, italicComments: true,
  codeFontSize: 13, density: 'comfortable', chatWidth: 'standard', motion: 'system',
  motionSpeed: 'standard', palette: 'classic', lightColors: {}, darkColors: {}, homeWallpaper: 'none', customWallpaper: '',
  uiFont: 'plex', promptFont: '', terminalFont: '', terminalFontSize: 0, wrapCode: false, math: true, contrast: 'standard', customCss: '', cssOn: true, darkLook: null,
};

function choice<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? value as T : fallback;
}

function size(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

const font = (value: unknown, known: object, fallback: string) => (typeof value === 'string' && (value === '' ? fallback === '' : value in known || fontName.test(value)) ? value : fallback);
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
function normalizeLook(value: unknown): DarkLook | null {
  if (!value || typeof value !== 'object') return null;
  const look = value as Record<string, unknown>;
  return {
    palette: choice(look.palette, Object.keys(palettePresets) as PalettePreset[], defaultAppearance.palette),
    accent: choice(look.accent, Object.keys(accentColors) as (keyof typeof accentColors)[], defaultAppearance.accent),
    tint: choice(look.tint, Object.keys(tintLevels) as (keyof typeof tintLevels)[], defaultAppearance.tint),
    syntax: choice(look.syntax, Object.keys(syntaxPresets) as (keyof typeof syntaxPresets)[], defaultAppearance.syntax),
  };
}

function finishForGlossiness(level: number): AppearancePreferences['finish'] {
  return level === glossLevels.Paper ? 'paper' : 'glossy';
}

/** Validate each preference independently so old or damaged values stay recoverable. */
export function normalizeAppearance(value: unknown): AppearancePreferences {
  const prefs = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const customWallpaper = validWallpaperData(prefs.customWallpaper) ? prefs.customWallpaper : '';
  // Older saves only have the binary finish. Keep it in sync for older clients.
  const glossiness = size(prefs.glossiness, 0, 100, prefs.finish === 'glossy' ? glossLevels.Glossy : glossLevels.Paper);
  return {
    theme: choice(prefs.theme, ['light', 'dark', 'system'], defaultAppearance.theme),
    accent: choice(prefs.accent, Object.keys(accentColors) as (keyof typeof accentColors)[], defaultAppearance.accent),
    finish: finishForGlossiness(glossiness),
    glossiness,
    tint: choice(prefs.tint, Object.keys(tintLevels) as (keyof typeof tintLevels)[], defaultAppearance.tint),
    thinking: choice(prefs.thinking, ['ribbon', 'pulse'], defaultAppearance.thinking),
    syntax: choice(prefs.syntax, Object.keys(syntaxPresets) as (keyof typeof syntaxPresets)[], defaultAppearance.syntax),
    codeFont: font(prefs.codeFont, codeFonts, defaultAppearance.codeFont),
    boldKeywords: typeof prefs.boldKeywords === 'boolean' ? prefs.boldKeywords : defaultAppearance.boldKeywords,
    italicComments: typeof prefs.italicComments === 'boolean' ? prefs.italicComments : defaultAppearance.italicComments,
    chatFont: font(prefs.chatFont, textFonts, defaultAppearance.chatFont),
    chatFontSize: size(prefs.chatFontSize, 12, 20, defaultAppearance.chatFontSize),
    codeFontSize: size(prefs.codeFontSize, 11, 18, defaultAppearance.codeFontSize),
    density: choice(prefs.density, ['comfortable', 'compact'], defaultAppearance.density),
    chatWidth: choice(prefs.chatWidth, ['standard', 'wide', 'full'], defaultAppearance.chatWidth),
    motion: choice(prefs.motion, ['system', 'reduced'], defaultAppearance.motion),
    motionSpeed: choice(prefs.motionSpeed, ['fast', 'standard', 'slow'], defaultAppearance.motionSpeed),
    palette: choice(prefs.palette, Object.keys(palettePresets) as PalettePreset[], defaultAppearance.palette),
    homeWallpaper: choice(prefs.homeWallpaper, ['none', ...Object.keys(homeWallpapers) as (keyof typeof homeWallpapers)[],
      ...(customWallpaper ? ['custom' as const] : [])], 'none'),
    customWallpaper,
    lightColors: normalizePalette(prefs.lightColors),
    darkColors: normalizePalette(prefs.darkColors),
    uiFont: font(prefs.uiFont, textFonts, defaultAppearance.uiFont),
    promptFont: font(prefs.promptFont, textFonts, ''),
    terminalFont: font(prefs.terminalFont, codeFonts, ''),
    terminalFontSize: size(prefs.terminalFontSize, 9, 24, 0),
    wrapCode: flag(prefs.wrapCode, defaultAppearance.wrapCode),
    math: flag(prefs.math, defaultAppearance.math),
    contrast: choice(prefs.contrast, Object.keys(contrastLevels) as (keyof typeof contrastLevels)[], defaultAppearance.contrast),
    customCss: typeof prefs.customCss === 'string' && prefs.customCss.length <= CSS_LIMIT ? prefs.customCss : '',
    cssOn: flag(prefs.cssOn, defaultAppearance.cssOn),
    darkLook: normalizeLook(prefs.darkLook),
  };
}

let cachedRawAppearance: string | null | undefined = undefined;
let cachedLegacyTheme: string | null | undefined = undefined;
let cachedAppearance: AppearancePreferences | null = null;
let lastAppliedSignature = '';

export function loadAppearance(fresh = false): AppearancePreferences {
  try {
    const saved = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!fresh && cachedAppearance && saved !== null && saved === cachedRawAppearance) {
      return cachedAppearance;
    }
    if (saved) {
      try {
        cachedRawAppearance = saved;
        cachedLegacyTheme = undefined;
        cachedAppearance = normalizeAppearance(JSON.parse(saved));
        return cachedAppearance;
      } catch { /* Fall back to the previous theme preference. */ }
    }
    const legacy = localStorage.getItem('lmcode-theme');
    if (!fresh && cachedAppearance && cachedRawAppearance === null && legacy === cachedLegacyTheme) {
      return cachedAppearance;
    }
    cachedRawAppearance = null;
    cachedLegacyTheme = legacy;
    cachedAppearance = normalizeAppearance({ theme: legacy });
    return cachedAppearance;
  } catch {
    cachedRawAppearance = undefined;
    cachedLegacyTheme = undefined;
    cachedAppearance = null;
    return { ...defaultAppearance };
  }
}

const watchers = new Set<() => void>();
export const watchAppearance = (listener: () => void) => { watchers.add(listener); return () => { watchers.delete(listener); }; };
export function cacheAppearance(preferences: AppearancePreferences): void {
  cachedAppearance = preferences;
  queueMicrotask(() => { for (const listener of watchers) listener(); });
  try {
    cachedRawAppearance = localStorage.getItem(APPEARANCE_STORAGE_KEY);
  } catch {
    cachedRawAppearance = undefined;
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function prefersReducedMotion(): boolean {
  return document.documentElement.dataset.motion === 'reduced' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function resolveTheme(theme: ThemePreference, dark = systemPrefersDark()): ResolvedTheme {
  return theme === 'system' ? dark ? 'dark' : 'light' : theme;
}

const textStacks: Record<string, string> = {
  plex: "'IBM Plex Sans', 'Segoe UI', sans-serif",
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  serif: "'IBM Plex Serif', Georgia, serif",
};
const codeStacks: Record<string, string> = {
  jetbrains: "'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace",
  system: "ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
  courier: "'Courier New', Courier, 'Liberation Mono', monospace",
};
/** The font and what stands in for it where it is missing. */
export const textStack = (name: string) => textStacks[name] ?? `'${name}', ${textStacks.plex}`;
export const codeStack = (name: string) => codeStacks[name] ?? `'${name}', ${codeStacks.jetbrains}`;

/** The look for one mode. At night it can be another one. */
export function forTheme(preferences: AppearancePreferences, theme: ResolvedTheme): AppearancePreferences {
  return theme === 'dark' && preferences.darkLook ? { ...preferences, ...preferences.darkLook } : preferences;
}

export function applyAppearance(all: AppearancePreferences, theme = resolveTheme(all.theme)): void {
  const root = document.documentElement;
  const preferences = forTheme(all, theme);
  const { customWallpaper, customCss, ...plain } = preferences;
  const sig = `${theme}|${JSON.stringify(plain)}|${customCss}|${customWallpaper.length}|${customWallpaper.slice(0, 32)}`;
  if (sig === lastAppliedSignature && root.dataset.theme === theme) return;
  lastAppliedSignature = sig;
  root.dataset.theme = theme;
  root.dataset.accent = preferences.accent;
  root.dataset.finish = finishForGlossiness(preferences.glossiness);
  root.toggleAttribute('data-glass', preferences.glossiness > glossLevels.Glossy);
  root.style.setProperty('--gloss-level', String(preferences.glossiness / 100));
  root.dataset.thinking = preferences.thinking;
  root.dataset.syntax = preferences.syntax;
  root.dataset.codeFont = preferences.codeFont;
  root.dataset.terminalFont = `${preferences.terminalFont || preferences.codeFont}:${preferences.terminalFontSize || preferences.codeFontSize}`;
  root.toggleAttribute('data-wrap-code', preferences.wrapCode);
  root.style.setProperty('--keyword-weight', preferences.boldKeywords ? '700' : '400');
  root.style.setProperty('--comment-style', preferences.italicComments ? 'italic' : 'normal');
  root.dataset.density = preferences.density;
  root.dataset.motion = preferences.motion;
  root.dataset.motionSpeed = preferences.motionSpeed;
  root.dataset.palette = preferences.palette;
  root.dataset.chatWidth = preferences.chatWidth;
  root.dataset.chatFont = preferences.chatFont;
  const wallpaper = wallpaperUrl(preferences.homeWallpaper, preferences.customWallpaper);
  const wallpaperStyle = wallpaper ? `url("${wallpaper}")` : '';
  if (root.style.getPropertyValue('--home-wallpaper') !== wallpaperStyle) {
    if (wallpaperStyle) root.style.setProperty('--home-wallpaper', wallpaperStyle);
    else root.style.removeProperty('--home-wallpaper');
  }
  root.dataset.homeWallpaper = wallpaper ? preferences.homeWallpaper : 'none';
  const palette = accentColors[preferences.accent];
  const overrides = preferences[theme === 'dark' ? 'darkColors' : 'lightColors'];
  const customAccent = overrides['--accent'];
  const accent = customAccent ?? palette[theme];
  const strong = customAccent
    ? mixHex(accent, theme === 'dark' ? '#ffffff' : '#000000', 0.14)
    : theme === 'dark' ? palette.strongDark : palette.strongLight;
  const accentStyles = {
    '--accent': accent, '--accent-strong': strong, '--accent-2': accent, '--accent-3': accent,
    '--accent-soft': `${accent}18`, '--accent-subtle': `${accent}08`, '--focus-border': accent,
    '--button-bg': accent, '--button-text': customAccent
      ? (contrastRatio(accent, '#ffffff') >= contrastRatio(accent, '#000000') ? '#ffffff' : '#000000')
      : theme === 'dark' ? '#141417' : '#ffffff',
    '--active': `${accent}${theme === 'dark' ? '28' : '14'}`,
  };
  const useAppColor = preferences.accent !== 'cobalt' || !!customAccent;
  const tint = tintAmount(preferences.tint, useAppColor);
  const colors: Record<string, string> = {
    ...(tint ? tintApplication(accent, theme, preferences.palette, tint) : {}),
    ...overrides,
    ...(overrides['--text'] ? { '--foreground': overrides['--text'] } : {}),
    ...(overrides['--secondary'] ? { '--muted': overrides['--secondary'], '--rail-text': overrides['--secondary'] } : {}),
    ...(overrides['--sidebar'] ? { '--rail-bg': overrides['--sidebar'] } : {}),
    ...(overrides['--surface'] ? { '--overlay': overrides['--surface'], '--elevated': overrides['--surface'] } : {}),
    ...(useAppColor ? accentStyles : {}),
  };
  // Keep the outline and fill paired with each customized activity label.
  for (const token of paletteTokens) {
    if (!token.startsWith('--cat-')) continue;
    const color = overrides[token];
    for (const [suffix, alpha] of [['soft', '14'], ['border', '40']]) {
      const name = `${token}-${suffix}`;
      if (color) root.style.setProperty(name, color + alpha);
      else root.style.removeProperty(name);
    }
  }
  const aliases = ['--foreground', '--muted', '--rail-text', '--rail-bg', '--overlay', '--elevated', '--hover', '--border-strong', '--folder'];
  for (const name of new Set([...paletteTokens, ...Object.keys(accentStyles), ...aliases])) {
    if (colors[name]) root.style.setProperty(name, colors[name]);
    else root.style.removeProperty(name);
  }
  if (preferences.contrast !== 'standard') {
    // From the finished palette, so it works with every look and with single colors.
    const styles = getComputedStyle(root);
    const read = (name: string) => styles.getPropertyValue(name).trim();
    const [ink, paper] = [read('--text'), read('--surface')];
    const high = preferences.contrast === 'high';
    if (hexColor.test(ink) && hexColor.test(paper)) for (const name of ['--secondary', '--muted', '--border', '--border-strong', '--code-gutter', '--rail-text']) {
      const color = read(name);
      if (hexColor.test(color)) root.style.setProperty(name, mixHex(color, high ? ink : paper, high ? 0.36 : 0.22));
    }
  }
  root.style.setProperty('--font-ui', textStack(preferences.uiFont));
  root.style.setProperty('--font-sans', textStack(preferences.uiFont));
  root.style.setProperty('--font-mono', codeStack(preferences.codeFont));
  root.style.setProperty('--terminal-font', codeStack(preferences.terminalFont || preferences.codeFont));
  root.style.setProperty('--terminal-font-size', `${preferences.terminalFontSize || preferences.codeFontSize}px`);
  root.style.setProperty('--chat-font', textStack(preferences.chatFont));
  root.style.setProperty('--prompt-font', textStack(preferences.promptFont || preferences.chatFont));
  root.style.setProperty('--chat-font-size', `${preferences.chatFontSize}px`);
  root.style.setProperty('--code-font-size', `${preferences.codeFontSize}px`);
  root.style.setProperty('--chat-max-width', preferences.chatWidth === 'standard' ? '824px' : preferences.chatWidth === 'wide' ? '1080px' : '100%');
  applyCustomCss(preferences.cssOn ? customCss : '');
}


function tintAmount(tint: AppearancePreferences['tint'], useAppColor: boolean): number {
  if (tint === 'auto') return useAppColor ? 1 : 0;
  return tint === 'rich' ? 1.35 : tint === 'subtle' ? 0.45 : 0;
}

function mixHex(base: string, tint: string, strength: number): string {
  const channels = [1, 3, 5].map(offset => {
    const from = parseInt(base.slice(offset, offset + 2), 16);
    const to = parseInt(tint.slice(offset, offset + 2), 16);
    return Math.round(from + (to - from) * strength).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

function tintApplication(color: string, theme: ResolvedTheme, palette: PalettePreset, amount: number): Record<string, string> {
  const dark = theme === 'dark';
  const anchor = palette === 'indigo' ? (dark ? '#161222' : '#f6f3ff') : dark ? '#121216' : '#ffffff';
  const strength = (palette === 'graphite' ? 0.72 : 1) * amount;
  const tint = (light: number, night: number) => mixHex(anchor, color, (dark ? night : light) * strength);
  const text = mixHex(dark ? '#ffffff' : '#101016', color, 0.17);
  const secondary = mixHex(dark ? '#e2e5ed' : '#393945', color, 0.24);
  const sidebar = tint(0.19, 0.12);
  const border = tint(0.24, 0.24);
  return {
    '--background': tint(0.15, 0.075), '--sidebar': sidebar, '--rail-bg': sidebar,
    '--surface': tint(0.065, 0.10), '--input': tint(0.025, 0.14),
    '--elevated': tint(0.09, 0.17), '--overlay': tint(0.11, 0.16),
    '--text': text, '--foreground': text, '--secondary': secondary, '--muted': secondary, '--rail-text': secondary,
    '--border': border, '--border-strong': tint(0.39, 0.43), '--hover': tint(0.18, 0.21),
    '--folder': color, '--code-bg': tint(0.09, 0.105), '--code-fg': text,
    '--code-header-bg': tint(0.17, 0.17), '--code-border': border, '--code-gutter': secondary,
  };
}

function luminance(hex: string): number {
  const rgb = [1, 3, 5].map(offset => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

export function contrastRatio(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

type Look = Pick<AppearancePreferences, 'palette' | 'accent' | 'tint' | 'syntax' | 'glossiness' | 'homeWallpaper'> & { label: string };
const plain = { glossiness: glossLevels.Paper, homeWallpaper: 'none' } as const;

/** Complete looks. Each one works in light and dark and can be changed further. */
export const looks = {
  standard: { label: 'LM Code', palette: 'classic', accent: 'cobalt', tint: 'auto', syntax: 'auto', ...plain },
  graphite: { label: 'Graphite', palette: 'graphite', accent: 'onyx', tint: 'off', syntax: 'auto', ...plain },
  indigo: { label: 'Indigo', palette: 'indigo', accent: 'iris', tint: 'off', syntax: 'auto', ...plain },
  forest: { label: 'Forest', palette: 'classic', accent: 'forest', tint: 'subtle', syntax: 'lagoon', ...plain },
  ember: { label: 'Ember', palette: 'classic', accent: 'orange', tint: 'subtle', syntax: 'ember', ...plain },
  plum: { label: 'Plum', palette: 'indigo', accent: 'orchid', tint: 'subtle', syntax: 'bloom', ...plain },
  blossom: { label: 'Blossom', palette: 'classic', accent: 'rose', tint: 'subtle', syntax: 'bloom', glossiness: 70, homeWallpaper: 'sakura' },
  coast: { label: 'Coast', palette: 'classic', accent: 'teal', tint: 'subtle', syntax: 'lagoon', glossiness: 70, homeWallpaper: 'ocean' },
  alpine: { label: 'Alpine', palette: 'graphite', accent: 'blue', tint: 'off', syntax: 'auto', glossiness: 85, homeWallpaper: 'mountains' },
  orbit: { label: 'Orbit', palette: 'indigo', accent: 'iris', tint: 'subtle', syntax: 'bloom', glossiness: 85, homeWallpaper: 'space' },
} as const satisfies Record<string, Look>;
export type LookId = keyof typeof looks;

/** A look sets every color, so single overrides make room for it. */
export function lookPatch(id: LookId): Partial<AppearancePreferences> {
  const { label: _, ...values } = looks[id];
  return { ...values, lightColors: {}, darkColors: {} };
}

/** With a separate dark look, each mode has its own answer. */
export function currentLook(all: AppearancePreferences, theme: ResolvedTheme = 'light'): LookId | undefined {
  const preferences = forTheme(all, theme);
  const split = !!all.darkLook;
  if ((!split || theme === 'light') && Object.keys(all.lightColors).length || (!split || theme === 'dark') && Object.keys(all.darkColors).length) return undefined;
  return (Object.keys(looks) as LookId[]).find(id => (Object.keys(looks[id]) as (keyof Look)[])
    .every(key => key === 'label' || looks[id][key] === preferences[key]));
}
/** A change to the colors, for both modes or only for the one in view. */
export function themePatch(preferences: AppearancePreferences, theme: ResolvedTheme, patch: Partial<AppearancePreferences>): Partial<AppearancePreferences> {
  if (!preferences.darkLook) return patch;
  const { lightColors, darkColors, palette, accent, tint, syntax, ...rest } = patch;
  const look = Object.fromEntries(Object.entries({ palette, accent, tint, syntax }).filter(([, value]) => value !== undefined));
  return theme === 'dark'
    ? { ...rest, ...(darkColors && { darkColors }), ...(Object.keys(look).length && { darkLook: { ...preferences.darkLook, ...look } }) }
    : { ...rest, ...look, ...(lightColors && { lightColors }) };
}

/** The surfaces of each palette, for pictures of a look that is not in use. A
 * test compares them with `tokens.css`, where the palettes are defined. */
export const paletteSurfaces: Record<PalettePreset, Record<ResolvedTheme, Record<'--background' | '--sidebar' | '--surface' | '--text' | '--border', string>>> = {
  classic: {
    light: { '--background': '#f5f6f8', '--sidebar': '#f5f6f8', '--surface': '#ffffff', '--text': '#191c23', '--border': '#e2e5eb' },
    dark: { '--background': '#141518', '--sidebar': '#18191d', '--surface': '#1c1d21', '--text': '#f2f3f6', '--border': '#32353e' },
  },
  graphite: {
    light: { '--background': '#edeff1', '--sidebar': '#e2e6ea', '--surface': '#fafbfc', '--text': '#252b32', '--border': '#cdd4dd' },
    dark: { '--background': '#17191d', '--sidebar': '#1d2127', '--surface': '#242830', '--text': '#e7eaf0', '--border': '#424b58' },
  },
  indigo: {
    light: { '--background': '#eeedf8', '--sidebar': '#e6e4f4', '--surface': '#faf9ff', '--text': '#282443', '--border': '#d5cfe6' },
    dark: { '--background': '#181627', '--sidebar': '#201d32', '--surface': '#28243c', '--text': '#efebfa', '--border': '#48415f' },
  },
};

/** The colors a look would give the app. */
export const lookColors = (id: LookId, theme: ResolvedTheme): Record<string, string> => themeColors({ ...looks[id], lightColors: {}, darkColors: {} }, theme);
/** The same for a theme with colors of its own. */
export function themeColors(look: Pick<AppearancePreferences, 'palette' | 'accent' | 'tint' | 'lightColors' | 'darkColors'>, theme: ResolvedTheme): Record<string, string> {
  const own = look[theme === 'dark' ? 'darkColors' : 'lightColors'];
  const accent = own['--accent'] ?? accentColors[look.accent][theme];
  const amount = tintAmount(look.tint, look.accent !== 'cobalt' || !!own['--accent']);
  const tinted = amount ? tintApplication(accent, theme, look.palette, amount) : {};
  return Object.fromEntries([...Object.entries(paletteSurfaces[look.palette][theme]).map(([name, color]) => [name, own[name as PaletteToken] ?? tinted[name] ?? color]), ['--accent', accent]]);
}
