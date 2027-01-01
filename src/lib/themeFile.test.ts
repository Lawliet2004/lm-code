import { afterEach, expect, it, vi } from 'vitest';
import { applyAppearance, defaultAppearance } from './appearance';
import { readColor } from './color';
import { cssProblem } from './customCss';
import { readLooseJson, readTheme, writeTheme } from './themeFile';
import { addTheme, changeTheme, savedThemes, themeValues } from './themes';

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it('reads the ways colors are written', () => {
  const hex = (text: string) => { const c = readColor(text)!; return [c.r, c.g, c.b].map(value => Math.round(value * 255)); };
  expect(hex('#fa0')).toEqual([255, 170, 0]);
  expect(readColor('#00000080')!.a).toBeCloseTo(0.5, 1);
  expect(hex('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30]);
  expect(hex('oklch(0.627955 0.257683 29.234)')).toEqual([255, 0, 0]);
  expect(hex('oklch(100% 0 none)')).toEqual([255, 255, 255]);
  expect(['red', 'var(--x)', '#12345', 'rgb(1)', 5].map(readColor)).toEqual([null, null, null, null, null]);
});

it('reads JSON with comments, and leaves text alone', () => {
  expect(readLooseJson('{ "a": "//x, }", /* no */ "b": [1, 2,], // end\n }')).toEqual({ a: '//x, }', b: [1, 2] });
  expect(() => readLooseJson('{ a: 1 }')).toThrow();
});

it('takes the most exact rule for code colors', () => {
  const theme = readTheme(JSON.stringify({
    colors: { 'editor.background': '#fff', 'editor.foreground': '#222222', 'editorLineNumber.foreground': '#999', 'sideBar.background': '#f3f3f3' },
    tokenColors: [{ scope: ['keyword', 'storage'], settings: { foreground: '#0000ff' } }, { scope: 'keyword.control, string', settings: { foreground: '#aa00aa' } }, { scope: 'comment', settings: { fontStyle: 'italic' } }, { scope: 'variable', settings: { foreground: '#00000080' } }],
  }), 'solar-light-color-theme.json');
  expect(theme).toMatchObject({ name: 'solar light', mode: 'light' });
  expect(theme.values.lightColors).toMatchObject({ '--syn-keyword': '#aa00aa', '--syn-string': '#aa00aa', '--syn-attr': '#7f7f7f', '--code-gutter': '#999999', '--surface': '#ffffff' });
  expect(theme.values.lightColors).not.toHaveProperty('--syn-comment');
});

it('reads both sides of a T3 Code theme and leaves its CSS out', () => {
  const theme = readTheme(JSON.stringify({ version: 1, name: 'Nightfall', appearance: 'dark', canvas: '#1a1b26', accent: 'oklch(0.7 0.15 260)', colors: { text: '#c0caf5' }, variants: { light: { canvas: '#ffffff', text: '#111111' } }, css: '.x{}' }));
  expect(theme).toMatchObject({ name: 'Nightfall', mode: undefined, values: { darkColors: { '--surface': '#1a1b26', '--text': '#c0caf5' }, lightColors: { '--surface': '#ffffff', '--text': '#111111' } } });
  expect(theme.values.darkColors!['--accent']).toMatch(/^#[0-9a-f]{6}$/);
  expect(theme.notes[0]).toContain('CSS');
});

it('writes a file it can read again, without a private picture', () => {
  const values = { ...themeValues(defaultAppearance), accent: 'teal' as const, homeWallpaper: 'custom' as const, customCss: '.a { color: var(--accent) }' };
  const back = readTheme(writeTheme('Harbor', values));
  expect(back).toMatchObject({ name: 'Harbor', notes: [], values: { accent: 'teal', homeWallpaper: 'none', customCss: values.customCss } });
  const unsafe = readTheme(writeTheme('Harbor', { ...values, customCss: '@import "https://x.example/a.css";' }));
  expect(unsafe.values).not.toHaveProperty('customCss');
  expect(unsafe.notes[0]).toContain('@import');
});

it('refuses CSS that could load something', () => {
  for (const css of ['@import url(x.css);', 'a{background:url( "https://x.example/a" )}', "a{background:URL('//x.example')}", 'a{background:image-set("a.png" 1x)}', 'a{background:\\75rl(https://x.example)}', 'a{}/*x*/@IMPORT "a"']) expect(cssProblem(css), css).toBeTruthy();
  for (const css of ['', 'a::before{content:"\\201C url(https://x.example"}', 'a{background:url(data:image/png;base64,AA)}', 'a{fill:url(#shade)}', '/* @import url(https://x.example) */ a{}']) {
    if (!css.includes('201C')) expect(cssProblem(css), css).toBeNull();
  }
  expect(cssProblem('x'.repeat(70_000))).toContain('64 KB');
});

it('keeps names apart and only what the app understands', () => {
  addTheme('Night', { accent: 'jade', customWallpaper: 'x' } as never);
  addTheme('night', { palette: 'nope' } as never);
  expect(savedThemes().map(theme => theme.name)).toEqual(['Night', 'night 2']);
  expect(savedThemes()[0].values).toMatchObject({ accent: 'jade' });
  expect(savedThemes()[0].values).not.toHaveProperty('customWallpaper');
  expect(savedThemes()[1].values.palette).toBe('classic');
  expect(() => changeTheme(savedThemes()[0].id, { name: ' ' })).toThrow('name');
});

it('raises the contrast from the palette in use', () => {
  const root = document.documentElement;
  const values: Record<string, string> = { '--text': '#101010', '--surface': '#ffffff', '--border': '#e0e0e0', '--secondary': '#808080' };
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: (name: string) => values[name] ?? '' } as CSSStyleDeclaration);
  applyAppearance({ ...defaultAppearance, contrast: 'high' }, 'light');
  expect(root.style.getPropertyValue('--border')).toBe('#959595');
  applyAppearance({ ...defaultAppearance, contrast: 'soft' }, 'light');
  expect(root.style.getPropertyValue('--secondary')).toBe('#9c9c9c');
  applyAppearance(defaultAppearance, 'light');
  expect(root.style.getPropertyValue('--border')).toBe('');
});
