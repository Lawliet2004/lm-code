import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '../styles.css';
import { APPEARANCE_STORAGE_KEY, defaultAppearance } from '../lib/appearance';
import { useAppearance } from '../lib/useAppearance';
import { AppearanceSettings } from './AppearanceSettings';

function Settings() {
  const appearance = useAppearance();
  return <AppearanceSettings preferences={appearance.preferences} theme={appearance.theme}
    onChange={appearance.update} onReset={appearance.reset} saveError={appearance.saveError} />;
}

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
  expect(screen.queryByRole('combobox', { name: 'Theme' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Base palette'), { target: { value: 'indigo' } });
  expect(root).toHaveAttribute('data-palette', 'indigo');
  const preview = within(screen.getByRole('region', { name: 'Live theme preview' }));
  expect(preview.getByLabelText('Syntax color preview').querySelector('.hljs-keyword')).toBeTruthy();
  fireEvent.change(preview.getByLabelText('Code preview'), { target: { value: 'python' } });
  expect(preview.getByLabelText('python source')).toHaveTextContent('def greet');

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
  fireEvent.click(screen.getByRole('button', { name: 'Reset light colors' }));
  expect(style()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Use dark appearance' }));
  expect(style()).toBe('#ffccaa');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(style()).toBe('');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toEqual(defaultAppearance);
});

it('replays the sample at the selected speed and respects reduced motion', () => {
  render(<Settings />);
  const firstCard = screen.getByText('Workspace ready').closest('.appearance-motion-card');
  fireEvent.click(screen.getByRole('button', { name: 'Replay animation' }));
  expect(firstCard).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Animation speed'), { target: { value: 'slow' } });
  expect(document.documentElement).toHaveAttribute('data-motion-speed', 'slow');
  const motion = screen.getByRole('switch', { name: 'Reduce motion' });
  expect(motion).not.toBeChecked();
  fireEvent.click(motion);
  expect(motion).toBeChecked();
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeDisabled();
  expect(screen.getByText('Workspace ready').closest('.appearance-motion-card')).not.toHaveClass('is-animated');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ motion: 'reduced', motionSpeed: 'slow' });
  fireEvent.click(motion);
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeEnabled();
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ motion: 'system' });
});

it('does not play motion when the operating system asks to reduce it', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  render(<Settings />);
  expect(screen.getByRole('button', { name: 'Replay animation' })).toBeDisabled();
});

it('applies a bundled home wallpaper, restores it on reopen and supports clearing it', () => {
  const first = render(<Settings />);
  fireEvent.click(screen.getByRole('button', { name: 'Cherry blossom' }));
  expect(document.documentElement).toHaveAttribute('data-home-wallpaper', 'sakura');
  expect(document.documentElement.style.getPropertyValue('--home-wallpaper')).toContain('sakura');
  first.unmount();

  render(<Settings />);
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
  const section = within(screen.getByRole('region', { name: 'Glossiness' }));
  const slider = section.getByRole('slider', { name: 'Gloss intensity' });
  const level = () => root.style.getPropertyValue('--gloss-level');
  expect(slider).toHaveValue('0');
  for (const [name, amount] of [['Satin', 25], ['Glossy', 50], ['Glass', 100], ['Paper', 0]] as const) {
    const preset = section.getByRole('button', { name });
    fireEvent.click(preset);
    expect(preset).toHaveAttribute('aria-pressed', 'true');
    expect(slider).toHaveValue(String(amount));
    expect(section.getByText(`${amount}%`)).toBeInTheDocument();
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
  expect(screen.getByRole('slider', { name: 'Gloss intensity' })).toHaveValue('73');
  expect(level()).toBe('0.73');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(level()).toBe('0');
  expect(root).toHaveAttribute('data-finish', 'paper');
  fireEvent.click(screen.getByRole('button', { name: 'Undo reset' }));
  expect(level()).toBe('0.73');
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ glossiness: 73, theme: 'dark' });
});

it('saves a glossy workspace with independent code styling and can undo a full reset', () => {
  const first = render(<Settings />);
  const root = document.documentElement;
  const select = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.getByRole('button', { name: 'Paper' })).toHaveAttribute('aria-pressed', 'true');
  const preview = screen.getByRole('region', { name: 'Live theme preview' });
  expect(preview.querySelectorAll('.thinking-indicator svg path')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Glossy' }));
  fireEvent.click(screen.getByRole('button', { name: 'Jade app color' }));
  select('Workspace tint', 'rich');
  select('Syntax palette', 'ember');
  select('Code font', 'system');
  select('Thinking indicator', 'pulse');
  fireEvent.click(screen.getByLabelText('Bold keywords'));
  fireEvent.click(screen.getByLabelText('Italic comments'));
  fireEvent.click(screen.getByRole('button', { name: 'Alpine lake' }));
  const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!);
  expect(saved).toMatchObject({ finish: 'glossy', accent: 'jade', tint: 'rich', syntax: 'ember', codeFont: 'system',
    boldKeywords: true, italicComments: false, thinking: 'pulse', homeWallpaper: 'mountains' });
  first.unmount();
  render(<Settings />);
  expect(root.dataset).toMatchObject({ finish: 'glossy', codeFont: 'system', syntax: 'ember', thinking: 'pulse' });
  expect(root.style.getPropertyValue('--keyword-weight')).toBe('700');
  expect(root.style.getPropertyValue('--comment-style')).toBe('normal');
  fireEvent.click(screen.getByRole('button', { name: 'Reset appearance' }));
  expect(root.dataset).toMatchObject({ finish: 'paper', codeFont: 'jetbrains', syntax: 'auto', thinking: 'ribbon' });
  fireEvent.click(screen.getByRole('button', { name: 'Undo reset' }));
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
  fireEvent.change(screen.getByLabelText('Workspace tint'), { target: { value: 'off' } });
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
