import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '../styles.css';
import { APPEARANCE_STORAGE_KEY, contrastRatio, currentLook, defaultAppearance, lookColors, lookPatch, looks, normalizeAppearance, paletteSurfaces, type LookId } from '../lib/appearance';
import { useAppearance } from '../lib/useAppearance';
import { AppearanceSettings } from './AppearanceSettings';

function Settings() {
  const appearance = useAppearance();
  return <AppearanceSettings preferences={appearance.preferences} theme={appearance.theme}
    onChange={appearance.update} onReset={appearance.reset} saveError={appearance.saveError} />;
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const open = (tab: string) => fireEvent.click(screen.getByRole('tab', { name: tab }));
const fine = () => { open('Theme'); press('Fine-tune colors'); };
const choose = (group: string, answer: string) => fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name: answer }));
const stored = () => JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!);

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
  vi.unstubAllGlobals();
});

it('previews syntax overrides immediately, preserves both variants and restores defaults', () => {
  const root = document.documentElement;
  const style = () => root.style.getPropertyValue('--syn-keyword');
  const editKeyword = (value: string) => {
    const input = screen.getByLabelText('Keywords', { selector: 'input[type=text]' });
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  const first = render(<Settings />);
  fine();
  choose('Base palette', 'Indigo');
  expect(root).toHaveAttribute('data-palette', 'indigo');
  const preview = within(screen.getByRole('region', { name: 'Live theme preview' }));
  expect(preview.getByLabelText('Syntax color preview').querySelector('.hljs-keyword')).toBeTruthy();
  open('Text & code');
  fireEvent.click(preview.getByRole('combobox', { name: 'Sample' }));
  fireEvent.click(screen.getByRole('option', { name: 'Python' }));
  expect(preview.getByLabelText('python source')).toHaveTextContent('def greet');
  fine();

  fireEvent.click(screen.getByRole('button', { name: 'Syntax highlighting' }));
  editKeyword('invalid');
  expect(screen.getByText('Use # followed by six hex digits.')).toBeInTheDocument();
  expect(style()).toBe('');
  editKeyword('#FF0000');
  expect(style()).toBe('#ff0000');

  fireEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
  expect(style()).toBe('');
  editKeyword('#ffccaa');
  fireEvent.click(screen.getByRole('button', { name: 'Use light appearance' }));
  expect(style()).toBe('#ff0000');

  first.unmount();
  render(<Settings />);
  expect(style()).toBe('#ff0000');
  fine();
  press('Reset light colors');
  expect(style()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
  expect(style()).toBe('#ffccaa');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(style()).toBe('');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toEqual(defaultAppearance);
});

it('replays the sample at the selected speed and respects reduced motion', () => {
  render(<Settings />);
  open('Layout & motion');
  const step = () => screen.getByText('Thinking').closest('.appearance-mini-step');
  const first = step();
  press('Replay animation');
  expect(first).not.toBeInTheDocument();
  choose('Animation speed', 'Slow');
  expect(document.documentElement).toHaveAttribute('data-motion-speed', 'slow');
  const motion = screen.getByRole('switch', { name: 'Reduce motion' });
  expect(motion).not.toBeChecked();
  fireEvent.click(motion);
  expect(motion).toBeChecked();
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeDisabled();
  expect(document.documentElement).toHaveAttribute('data-motion', 'reduced');
  expect(stored()).toMatchObject({ motion: 'reduced', motionSpeed: 'slow' });
  fireEvent.click(motion);
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeEnabled();
  expect(stored()).toMatchObject({ motion: 'system' });
});

it('does not play motion when the operating system asks to reduce it', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  render(<Settings />);
  open('Layout & motion');
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeDisabled();
  expect(screen.getByText('Your device already asks for less motion.')).toBeInTheDocument();
});

it('applies a bundled home wallpaper, restores it on reopen and supports clearing it', () => {
  const first = render(<Settings />);
  open('Background');
  fireEvent.click(screen.getByRole('button', { name: 'Cherry blossom' }));
  expect(document.documentElement).toHaveAttribute('data-home-wallpaper', 'sakura');
  expect(document.documentElement.style.getPropertyValue('--home-wallpaper')).toContain('sakura');
  first.unmount();

  render(<Settings />);
  open('Background');
  expect(screen.getByRole('button', { name: 'Cherry blossom' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'None' }));
  expect(document.documentElement).toHaveAttribute('data-home-wallpaper', 'none');
  expect(document.documentElement.style.getPropertyValue('--home-wallpaper')).toBe('');
});

it('supports selecting the Onyx black app color option', () => {
  render(<Settings />);
  const onyxButton = screen.getByRole('button', { name: 'Onyx app color' });
  fireEvent.click(onyxButton);
  expect(onyxButton).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement).toHaveAttribute('data-accent', 'onyx');
  expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#141417');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ accent: 'onyx' });
});

it('applies gloss presets and custom percentages live, including after a reload and reset', () => {
  const first = render(<Settings />);
  const root = document.documentElement;
  open('Background');
  const section = within(screen.getByRole('group', { name: 'Surface finish' }));
  const slider = screen.getByRole('slider', { name: 'Gloss intensity' });
  const level = () => root.style.getPropertyValue('--gloss-level');
  expect(slider).toHaveValue('0');
  for (const [name, amount] of [['Satin', 25], ['Glossy', 50], ['Glass', 100], ['Paper', 0]] as const) {
    const preset = section.getByRole('button', { name });
    fireEvent.click(preset);
    expect(preset).toHaveAttribute('aria-pressed', 'true');
    expect(slider).toHaveValue(String(amount));
    expect(screen.getByText(`${name} · ${amount}%`)).toBeInTheDocument();
    expect(level()).toBe(String(amount / 100));
    expect(root.hasAttribute('data-glass')).toBe(amount > 50);
  }
  fireEvent.change(slider, { target: { value: '73' } });
  expect(section.queryByRole('button', { pressed: true })).toBeNull();
  expect(slider).toHaveAttribute('aria-valuetext', '73% (Custom)');
  expect(root).toHaveAttribute('data-finish', 'glossy');
  expect(level()).toBe('0.73');
  fireEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
  first.unmount();
  render(<Settings />);
  open('Background');
  expect(screen.getByRole('slider', { name: 'Gloss intensity' })).toHaveValue('73');
  expect(level()).toBe('0.73');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(level()).toBe('0');
  expect(root).toHaveAttribute('data-finish', 'paper');
  press('Undo');
  expect(level()).toBe('0.73');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ glossiness: 73, theme: 'dark' });
});

it('saves a glossy workspace with independent code styling and can undo a full reset', () => {
  const first = render(<Settings />);
  const root = document.documentElement;
  const select = (label: string, option: string) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click(screen.getByRole('option', { name: option })); };
  const preview = screen.getByRole('region', { name: 'Live theme preview' });
  expect(preview.querySelectorAll('.thinking-indicator svg path')).toHaveLength(2);
  press('Jade app color');
  press('Fine-tune colors');
  choose('Workspace tint', 'Rich');
  open('Background');
  expect(screen.getByRole('button', { name: 'Paper' })).toHaveAttribute('aria-pressed', 'true');
  press('Glossy');
  press('Alpine lake');
  open('Text & code');
  select('Syntax palette', 'Ember');
  select('Code font', 'System mono');
  fireEvent.click(screen.getByLabelText('Bold keywords'));
  fireEvent.click(screen.getByLabelText('Italic comments'));
  select('Chat font', 'IBM Plex Serif');
  open('Layout & motion');
  choose('Thinking indicator', 'Dot');
  const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!);
  expect(saved).toMatchObject({ finish: 'glossy', accent: 'jade', tint: 'rich', syntax: 'ember', codeFont: 'system',
    boldKeywords: true, italicComments: false, thinking: 'pulse', homeWallpaper: 'mountains', chatFont: 'serif' });
  first.unmount();
  render(<Settings />);
  expect(root.dataset).toMatchObject({ finish: 'glossy', codeFont: 'system', syntax: 'ember', thinking: 'pulse' });
  expect(root.style.getPropertyValue('--keyword-weight')).toBe('700');
  expect(root.style.getPropertyValue('--comment-style')).toBe('normal');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(root.dataset).toMatchObject({ finish: 'paper', codeFont: 'jetbrains', syntax: 'auto', thinking: 'ribbon' });
  press('Undo');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toEqual(saved);
});

it('retains a custom accent in the other theme and supports controls-only tint', () => {
  render(<Settings />);
  const style = document.documentElement.style;
  const input = screen.getByLabelText('Custom light color');
  fireEvent.change(input, { target: { value: '#A122DD' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(style.getPropertyValue('--accent')).toBe('#a122dd');
  expect(style.getPropertyValue('--surface')).not.toBe('');
  press('Fine-tune colors');
  choose('Workspace tint', 'Controls only');
  expect(style.getPropertyValue('--surface')).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
  fireEvent.click(screen.getByRole('button', { name: 'Teal app color' }));
  expect(style.getPropertyValue('--accent')).toBe('#71d9ce');
  fireEvent.click(screen.getByRole('button', { name: 'Use light appearance' }));
  expect(style.getPropertyValue('--accent')).toBe('#a122dd');
  fireEvent.click(screen.getByRole('button', { name: 'Reset app color' }));
  expect(style.getPropertyValue('--accent')).toBe('#00736e');
});

it('previews file edits and resets each color group without losing other overrides', () => {
  render(<Settings />);
  fine();
  const style = document.documentElement.style;
  fireEvent.click(screen.getByRole('button', { name: 'File changes' }));
  expect(screen.getByLabelText('File changes excerpt')).toHaveTextContent('Hello');
  fireEvent.change(screen.getByLabelText('Pick added lines color'), { target: { value: '#f6f6f6' } });
  fireEvent.change(screen.getByLabelText('Pick added text color'), { target: { value: '#ffffff' } });
  expect(screen.getByText(/Low contrast/)).toHaveTextContent('Added text on added lines');
  fireEvent.click(screen.getByRole('button', { name: 'Tool activity' }));
  fireEvent.change(screen.getByLabelText('Pick commands color'), { target: { value: '#224477' } });
  expect(style.getPropertyValue('--cat-command-soft')).toBe('#22447714');
  fireEvent.click(screen.getByRole('button', { name: 'Reset file changes' }));
  expect(style.getPropertyValue('--diff-add-bg')).toBe('');
  expect(style.getPropertyValue('--cat-command')).toBe('#224477');
  fireEvent.click(screen.getByRole('button', { name: 'Reset light colors' }));
  expect(style.getPropertyValue('--cat-command-soft')).toBe('');
});

it('applies a complete look, says which one is on, and takes it back', () => {
  render(<Settings />);
  const root = document.documentElement;
  expect(screen.getByRole('button', { name: 'LM Code look' })).toHaveAttribute('aria-pressed', 'true');
  press('Teal app color');
  expect(screen.getByText('Your own mix')).toBeInTheDocument();
  press('Alpine look');
  expect(root.dataset).toMatchObject({ palette: 'graphite', accent: 'blue', homeWallpaper: 'mountains' });
  expect(root.hasAttribute('data-glass')).toBe(true);
  expect(screen.getByRole('button', { name: 'Alpine look' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('status')).toHaveTextContent('Alpine applied.');
  press('Undo');
  expect(root.dataset).toMatchObject({ palette: 'classic', accent: 'teal', homeWallpaper: 'none' });
  // A later change makes the offer to undo go away. It must not undo both.
  press('Graphite look');
  press('Use dark appearance');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(stored()).toMatchObject({ palette: 'graphite', theme: 'dark' });
});

it('keeps text, layout, motion and the own picture when a look is applied', () => {
  const mine = normalizeAppearance({ ...defaultAppearance, chatFontSize: 19, density: 'compact', motion: 'reduced', theme: 'dark', customWallpaper: 'data:image/jpeg;base64,AAAA', homeWallpaper: 'custom', darkColors: { '--text': '#ffffff' } });
  for (const id of Object.keys(looks) as LookId[]) {
    const next = normalizeAppearance({ ...mine, ...lookPatch(id) });
    expect(currentLook(next)).toBe(id);
    expect(next).toMatchObject({ chatFontSize: 19, density: 'compact', motion: 'reduced', theme: 'dark', customWallpaper: 'data:image/jpeg;base64,AAAA' });
  }
  expect(currentLook(mine)).toBeUndefined();
});

it('draws the looks in the colors they really have, readable in both modes', () => {
  const css = readFileSync('src/tokens.css', 'utf8');
  const block = (selector: string) => { const start = css.indexOf(`\n${selector} {`); return css.slice(start, css.indexOf('\n}', start)); };
  const places = { classic: [':root', ':root[data-theme=dark]'], graphite: [':root[data-palette=graphite]', ':root[data-palette=graphite][data-theme=dark]'], indigo: [':root[data-palette=indigo]', ':root[data-palette=indigo][data-theme=dark]'] } as const;
  for (const [palette, [light, dark]] of Object.entries(places)) {
    for (const [theme, selector] of [['light', light], ['dark', dark]] as const) {
      for (const [token, color] of Object.entries(paletteSurfaces[palette as keyof typeof places][theme])) expect(block(selector), `${palette} ${theme} ${token}`).toContain(`${token}: ${color};`);
    }
  }
  for (const id of Object.keys(looks) as LookId[]) for (const theme of ['light', 'dark'] as const) {
    const colors = lookColors(id, theme);
    expect(contrastRatio(colors['--text'], colors['--surface']), `${id} ${theme}`).toBeGreaterThan(7);
    expect(contrastRatio(colors['--accent'], colors['--surface']), `${id} ${theme} accent`).toBeGreaterThan(4.5);
  }
});

it('moves between tabs with the arrow keys', () => {
  render(<Settings />);
  const theme = screen.getByRole('tab', { name: 'Theme' });
  fireEvent.keyDown(theme, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Background' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Background' })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Background' }), { key: 'ArrowLeft' });
  fireEvent.keyDown(theme, { key: 'ArrowLeft' });
  expect(screen.getByRole('tab', { name: 'Custom CSS' })).toHaveAttribute('aria-selected', 'true');
});

it('gives dark mode a look of its own', () => {
  render(<Settings />);
  const style = document.documentElement.style;
  press('Ember look');
  fireEvent.click(screen.getByRole('switch', { name: 'Another look in dark mode' }));
  press('Use dark appearance');
  expect(screen.getByRole('heading', { name: 'Look in dark mode' })).toBeInTheDocument();
  press('Graphite look');
  expect(document.documentElement).toHaveAttribute('data-palette', 'graphite');
  expect(screen.getByRole('button', { name: 'Graphite look' })).toHaveAttribute('aria-pressed', 'true');
  press('Use light appearance');
  expect(document.documentElement).toHaveAttribute('data-palette', 'classic');
  expect(style.getPropertyValue('--accent')).toBe('#b04609');
  expect(screen.getByRole('button', { name: 'Ember look' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('switch', { name: 'Another look in dark mode' }));
  press('Use dark appearance');
  expect(document.documentElement).toHaveAttribute('data-palette', 'classic');
});

it('keeps, renames, applies and deletes themes', async () => {
  render(<Settings />);
  expect(screen.getByRole('button', { name: 'Save this one' })).toBeDisabled();
  press('Teal app color');
  press('Save this one');
  const name = screen.getByRole('textbox', { name: 'Name of My theme' });
  fireEvent.change(name, { target: { value: 'Harbor' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  expect(await screen.findByRole('button', { name: 'Use Harbor' })).toHaveAttribute('aria-pressed', 'true');
  press('Ember look');
  expect(screen.getByRole('button', { name: 'Use Harbor' })).toHaveAttribute('aria-pressed', 'false');
  press('Use Harbor');
  expect(stored().accent).toBe('teal');
  press('Undo');
  expect(stored().accent).toBe('orange');
  press('Actions for Harbor');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  expect(screen.queryByRole('button', { name: 'Use Harbor' })).toBeNull();
});

it('imports a VS Code theme for the mode it was made for', async () => {
  render(<Settings />);
  const text = `{ // by somebody
    "name": "Night Harbor", "type": "dark",
    "colors": { "editor.background": "#0b1020", "editor.foreground": "#dfe7ff", "sideBar.background": "#080c18", "button.background": "#5cc8ff", "panel.border": "#ffffff20", },
    "tokenColors": [ { "scope": "keyword", "settings": { "foreground": "#ff79c6" } } ] }`;
  fireEvent.change(screen.getByLabelText('Theme file'), { target: { files: [Object.assign(new File([text], 'x.json'), { text: async () => text })] } });
  expect(await screen.findByText('Night Harbor has only dark colors.')).toBeInTheDocument();
  expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  expect(stored().darkColors).toMatchObject({ '--surface': '#0b1020', '--accent': '#5cc8ff', '--syn-keyword': '#ff79c6', '--border': '#2a2e3c' });
  expect(screen.getByRole('button', { name: 'Use Night Harbor' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.change(screen.getByLabelText('Theme file'), { target: { files: [Object.assign(new File(['x'], 'x.json'), { text: async () => 'hello' })] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('This is not a theme file.');
});

it('applies custom CSS when it is safe, and turns it off again', async () => {
  render(<Settings />);
  open('Custom CSS');
  const field = screen.getByRole('textbox', { name: 'Custom CSS' });
  const style = () => document.getElementById('lmcode-custom-css')?.textContent;
  fireEvent.change(field, { target: { value: 'body { background: url(https://example.com/x.png) }' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Pictures and fonts have to be inside the file');
  fireEvent.blur(field);
  expect(stored()).toBeNull();
  fireEvent.change(field, { target: { value: 'body { outline: 0 }' } });
  fireEvent.blur(field);
  expect(style()).toBe('body { outline: 0 }');
  fireEvent.click(screen.getByRole('switch', { name: 'Use custom CSS' }));
  expect(style()).toBeUndefined();
  expect(stored().customCss).toBe('body { outline: 0 }');
});

it('uses any font by its name', async () => {
  render(<Settings />);
  open('Text & code');
  fireEvent.click(screen.getByRole('combobox', { name: 'Terminal font' }));
  fireEvent.click(screen.getByRole('option', { name: 'Another font…' }));
  const field = screen.getByRole('textbox', { name: 'Terminal font' });
  fireEvent.change(field, { target: { value: `x', serif; }` } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Write only its name');
  fireEvent.change(field, { target: { value: 'Berkeley Mono' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(document.documentElement.style.getPropertyValue('--terminal-font')).toMatch(/^'Berkeley Mono', 'JetBrains Mono'/);
  expect(document.documentElement.style.getPropertyValue('--font-mono')).toMatch(/^'JetBrains Mono'/);
  expect(screen.getByText(/Berkeley Mono is not on this computer/)).toBeInTheDocument();
});
