import type { AppearancePreferences, PaletteOverrides, PaletteToken, ResolvedTheme } from './appearance';
import { flatten, isDark, readColor, type Rgba } from './color';
import { cssProblem } from './customCss';

/** What a theme says about the app. Fonts, layout and motion are the person's own. */
export const THEME_KEYS = ['palette', 'accent', 'tint', 'syntax', 'glossiness', 'homeWallpaper', 'lightColors', 'darkColors', 'customCss'] as const;
export type ThemeValues = Pick<AppearancePreferences, typeof THEME_KEYS[number]>;
export interface ImportedTheme { name: string; values: Partial<ThemeValues>; /** The mode it was made for, when it has only one. */ mode?: ResolvedTheme; notes: string[] }

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {});

/** JSON the way VS Code writes it, with comments and a comma after the last entry. */
export function readLooseJson(text: string): unknown {
  let out = '';
  for (let at = 0; at < text.length; at++) {
    if (text[at] === '"') {
      const start = at++;
      while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
      out += text.slice(start, at + 1);
    } else if (text.startsWith('//', at)) { while (at < text.length && text[at] !== '\n') at++; out += '\n'; }
    else if (text.startsWith('/*', at)) { const end = text.indexOf('*/', at + 2); at = end < 0 ? text.length : end + 1; }
    else out += text[at];
  }
  // A comma right before a closing bracket, outside of text.
  return JSON.parse(out.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (found, close?: string) => close ?? found));
}

/** What a file leaves out and would otherwise stay in the app's own gray. */
function complete(colors: PaletteOverrides): PaletteOverrides {
  const next = { ...colors };
  if (next['--code-bg']) {
    next['--code-header-bg'] ??= next['--sidebar'] ?? next['--code-bg'];
    if (next['--border']) next['--code-border'] ??= next['--border'];
    if (next['--secondary']) next['--code-gutter'] ??= next['--secondary'];
  }
  return next;
}

/* VS Code -------------------------------------------------------------- */

const VSCODE: [PaletteToken, string[]][] = [
  ['--surface', ['editor.background']], ['--code-bg', ['editor.background']],
  ['--background', ['sideBar.background', 'activityBar.background', 'titleBar.activeBackground', 'editor.background']], ['--sidebar', ['sideBar.background', 'activityBar.background', 'editor.background']],
  ['--input', ['input.background', 'dropdown.background', 'editor.background']],
  ['--text', ['editor.foreground', 'foreground']], ['--code-fg', ['editor.foreground', 'foreground']], ['--secondary', ['descriptionForeground', 'sideBar.foreground', 'tab.inactiveForeground']],
  ['--border', ['panel.border', 'editorGroup.border', 'sideBar.border', 'input.border', 'contrastBorder']], ['--code-border', ['panel.border', 'editorGroup.border', 'sideBar.border']],
  ['--accent', ['button.background', 'textLink.foreground', 'focusBorder', 'activityBarBadge.background', 'progressBar.background']],
  ['--code-header-bg', ['editorGroupHeader.tabsBackground', 'tab.inactiveBackground']], ['--code-gutter', ['editorLineNumber.foreground']],
  ['--diff-add-bg', ['diffEditor.insertedLineBackground', 'diffEditor.insertedTextBackground']], ['--diff-del-bg', ['diffEditor.removedLineBackground', 'diffEditor.removedTextBackground']],
  ['--diff-add-fg', ['gitDecoration.addedResourceForeground', 'terminal.ansiGreen']], ['--diff-del-fg', ['gitDecoration.deletedResourceForeground', 'terminal.ansiRed']],
  ['--diff-add-edge', ['editorGutter.addedBackground', 'terminal.ansiGreen']], ['--diff-del-edge', ['editorGutter.deletedBackground', 'terminal.ansiRed']],
];
const SCOPES: [PaletteToken, string[]][] = [
  ['--syn-keyword', ['keyword.control', 'keyword', 'storage.type', 'storage']], ['--syn-string', ['string.quoted', 'string']], ['--syn-number', ['constant.numeric', 'constant.language', 'constant']],
  ['--syn-comment', ['comment']], ['--syn-function', ['entity.name.function', 'support.function', 'meta.function-call']], ['--syn-type', ['entity.name.type', 'support.type', 'support.class', 'entity.name.class']],
  ['--syn-attr', ['entity.other.attribute-name', 'variable.other.property', 'variable']], ['--syn-meta', ['entity.name.tag', 'meta.tag', 'punctuation.definition.tag']], ['--syn-link', ['markup.underline.link', 'string.other.link']],
];

function scopeColor(rules: unknown[], wanted: string[]): string | undefined {
  for (const want of wanted) {
    let best: { length: number; color: string } | undefined;
    for (const rule of rules.map(record)) {
      const color = record(rule.settings).foreground;
      if (typeof color !== 'string') continue;
      const scopes = Array.isArray(rule.scope) ? rule.scope : typeof rule.scope === 'string' ? rule.scope.split(',') : [];
      for (const scope of scopes) {
        const name = String(scope).trim();
        // The most exact rule wins, and of two equal ones the later one.
        if ((name === want || want.startsWith(`${name}.`)) && (!best || name.length >= best.length)) best = { length: name.length, color };
      }
    }
    if (best) return best.color;
  }
}

function fromVsCode(file: Raw): ImportedTheme {
  const colors = record(file.colors);
  const editor = readColor(colors['editor.background']);
  const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  const mode: ResolvedTheme = type.includes('light') ? 'light' : type.includes('dark') || type.startsWith('hc') ? 'dark' : editor && !isDark(editor) ? 'light' : 'dark';
  const base: Rgba = editor ?? (mode === 'dark' ? { r: .08, g: .08, b: .1, a: 1 } : { r: 1, g: 1, b: 1, a: 1 });
  const found: PaletteOverrides = {};
  for (const [token, names] of VSCODE) {
    const color = names.map(name => readColor(colors[name])).find(value => value && value.a > 0);
    if (color) found[token] = flatten(color, base);
  }
  const rules = Array.isArray(file.tokenColors) ? file.tokenColors : [];
  for (const [token, scopes] of SCOPES) {
    const color = readColor(scopeColor(rules, scopes));
    if (color) found[token] = flatten(color, base);
  }
  if (Object.keys(found).length < 4) throw new Error('This file has no colors LM Code can use.');
  const notes = [
    ...(typeof file.include === 'string' ? ['It builds on another file, so some colors may be missing.'] : []),
    ...(typeof file.tokenColors === 'string' ? ['Its code colors are in another file and were left out.'] : []),
  ];
  return { name: '', values: { palette: mode === 'dark' ? 'graphite' : 'classic', tint: 'off', syntax: 'auto', [mode === 'dark' ? 'darkColors' : 'lightColors']: complete(found) }, mode, notes };
}

/* T3 Code -------------------------------------------------------------- */

const T3: [PaletteToken, string[]][] = [
  ['--surface', ['canvas']], ['--background', ['chrome', 'sidebar']], ['--sidebar', ['sidebar', 'chrome']], ['--input', ['input', 'surface']], ['--text', ['text']], ['--secondary', ['textMuted', 'mutedForeground']],
  ['--border', ['border']], ['--accent', ['accent']], ['--code-bg', ['codeBackground']], ['--code-fg', ['codeForeground', 'text']],
];
const T3_SYNTAX: [PaletteToken, string[]][] = [
  ['--syn-keyword', ['keyword']], ['--syn-string', ['string']], ['--syn-number', ['number', 'constant']], ['--syn-comment', ['comment']], ['--syn-function', ['function']], ['--syn-type', ['type']],
  ['--syn-attr', ['attribute', 'property', 'variable']], ['--syn-meta', ['tag']], ['--syn-link', ['link_uri', 'link_text']],
];
function fromT3(file: Raw): ImportedTheme {
  const mode: ResolvedTheme = file.appearance === 'light' ? 'light' : 'dark';
  const variants = record(file.variants), syntax = record(file.syntax);
  const side = (colors: Raw, words: Raw): PaletteOverrides => {
    const canvas = readColor(colors.canvas) ?? undefined;
    const out: PaletteOverrides = {};
    for (const [token, names] of T3) { const color = names.map(name => readColor(colors[name])).find(Boolean); if (color) out[token] = flatten(color, canvas); }
    for (const [token, names] of T3_SYNTAX) { const color = names.map(name => readColor(record(words[name]).color)).find(Boolean); if (color) out[token] = flatten(color, canvas); }
    return out;
  };
  const own = side({ ...(file.canvas ? { canvas: file.canvas, chrome: file.canvas } : {}), ...(file.accent ? { accent: file.accent } : {}), ...record(file.colors) }, record(syntax[mode]));
  const other: ResolvedTheme = mode === 'dark' ? 'light' : 'dark';
  const second = side(record(variants[other]), record(syntax[other]));
  if (!Object.keys(own).length) throw new Error('This file has no colors LM Code can use.');
  const both = Object.keys(second).length > 0;
  return {
    name: '', mode: both ? undefined : mode, notes: file.css ? ['Its custom CSS belongs to T3 Code and was left out.'] : [],
    values: { palette: 'graphite', tint: 'off', syntax: 'auto', [`${mode}Colors`]: complete(own), ...(both && { [`${other}Colors`]: complete(second) }) },
  };
}

/* Our own -------------------------------------------------------------- */

const OWN = 'lmcode.theme/1';
export function writeTheme(name: string, values: ThemeValues): string {
  const { homeWallpaper, ...rest } = values;
  // A picture from this computer is not part of a theme.
  return `${JSON.stringify({ format: OWN, name, ...rest, homeWallpaper: homeWallpaper === 'custom' ? 'none' : homeWallpaper }, null, 2)}\n`;
}
function fromOwn(file: Raw): ImportedTheme {
  const problem = typeof file.customCss === 'string' && cssProblem(file.customCss);
  const values = Object.fromEntries(THEME_KEYS.filter(key => file[key] !== undefined && !(key === 'customCss' && problem)).map(key => [key, file[key]])) as Partial<ThemeValues>;
  return { name: '', values, notes: problem ? [`Its custom CSS was left out. ${problem}`] : [] };
}

/** Reads a theme of LM Code, T3 Code or VS Code. */
export function readTheme(text: string, fileName = ''): ImportedTheme {
  if (text.length > 2_000_000) throw new Error('This file is too large for a theme.');
  let file: Raw;
  try { file = record(readLooseJson(text)); } catch { throw new Error('This is not a theme file. Choose a JSON file from LM Code, T3 Code or VS Code.'); }
  const read = file.format === OWN ? fromOwn(file) : typeof file.appearance === 'string' && (file.canvas || 'canvas' in record(file.colors)) ? fromT3(file)
    : file.colors || file.tokenColors ? fromVsCode(file) : null;
  if (!read) throw new Error('This is not a theme file. Choose a JSON file from LM Code, T3 Code or VS Code.');
  const own = typeof file.name === 'string' ? file.name : typeof file.label === 'string' ? file.label : '';
  read.name = (own || fileName.replace(/\.[^.]+$/, '').replace(/[-_](color-)?theme$/i, '').replace(/[-_]+/g, ' ') || 'Imported theme').trim().slice(0, 48);
  return read;
}
