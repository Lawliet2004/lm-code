import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_SETTINGS_STORAGE_KEY,
  loadChatSettings,
} from '../lib/chatSettings';
import { SETTINGS_REGISTRY } from '../settings/registry';
import { ChatSettings } from './ChatSettings';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  api: {
    getPresentationMode: vi.fn(async () => ({
      defaultMode: 'auto',
      overrideMode: null,
      effectiveMode: 'auto',
    })),
    setPresentationMode: vi.fn(async () => {}),
  },
}));

const BASE_PREFS = {
  runtimePath: '',
  modelPath: '',
  projectorPath: '',
  temperature: 0.7,
  topP: 0.95,
  maxTokens: 2048,
  systemPrompt: 'Helpful assistant.',
  reasoningMode: 'auto' as const,
};

describe('ChatSettings', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CHAT_SETTINGS_STORAGE_KEY);
  });

  it('keeps instructions being typed when app data reloads, and saves them when leaving the field', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    const page = (preferences: typeof BASE_PREFS) => <ChatSettings preferences={preferences} busy={false} nativeAvailable onSave={onSave} />;
    const view = render(page(BASE_PREFS));
    const prompt = screen.getByLabelText('Instructions for every thread');
    await user.clear(prompt);
    await user.type(prompt, 'Answer briefly');
    view.rerender(page({ ...BASE_PREFS }));
    expect(prompt).toHaveValue('Answer briefly');
    await user.tab();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...BASE_PREFS, systemPrompt: 'Answer briefly' });
    view.rerender(page({ ...BASE_PREFS, systemPrompt: 'Saved elsewhere' }));
    expect(prompt).toHaveValue('Saved elsewhere');
  });

  it('saves every choice at once and resets a single one', async () => {
    const user = userEvent.setup();
    render(<ChatSettings preferences={BASE_PREFS} busy={false} nativeAvailable onSave={vi.fn(async () => {})} />);
    const pick = async (name: string, option: RegExp) => { await user.click(screen.getByRole('combobox', { name })); await user.click(screen.getByRole('option', { name: option })); };
    await user.click(screen.getByRole('switch', { name: 'Rich text composer' }));
    await user.click(screen.getByRole('radio', { name: 'Ctrl+Enter' }));
    await user.click(screen.getByRole('radio', { name: 'Wait in line' }));
    await user.click(screen.getByRole('switch', { name: 'Skills in the / menu' }));
    await pick('Tool calls', /Only the answers/);
    await pick('Announcements', /Everything/);
    await user.click(screen.getByRole('switch', { name: 'Thread status in the window title' }));
    expect(loadChatSettings()).toEqual({
      richTextComposer: false, sendShortcut: 'modEnter', showSkillsInSlashMenu: false, followUpBehavior: 'queue',
      toolCallsInChat: 'zen', screenReaderAnnouncements: 'everything', screenReaderWindowTitle: true,
    });
    await user.click(screen.getByRole('button', { name: 'Reset tool calls to default' }));
    expect(loadChatSettings().toolCallsInChat).toBe('all');
    expect(loadChatSettings().followUpBehavior).toBe('queue');
  });

  it('checks numbers for API models and shows what could not be saved', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});
    render(<ChatSettings preferences={BASE_PREFS} busy={false} nativeAvailable onSave={onSave} />);
    const temperature = screen.getByRole('spinbutton', { name: 'Temperature' });
    await user.clear(temperature);
    await user.type(temperature, '0,45{Enter}');
    expect(onSave).toHaveBeenLastCalledWith({ ...BASE_PREFS, temperature: 0.45 });
    await user.clear(temperature);
    await user.type(temperature, '9{Enter}');
    expect(onSave).toHaveBeenLastCalledWith({ ...BASE_PREFS, temperature: 2 });
    onSave.mockRejectedValueOnce(new Error('The settings file is read-only.'));
    await user.click(screen.getByRole('combobox', { name: 'Reasoning' }));
    await user.click(screen.getByRole('option', { name: /Thorough/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('read-only');
  });

  it('indexes new Chat section keywords in the settings registry', () => {
    const entry = SETTINGS_REGISTRY.find(item => item.page === 'inference');
    expect(entry?.keywords).toContain('rich text');
    expect(entry?.keywords).toContain('follow-up');
    expect(entry?.keywords).toContain('tool calls');
    expect(entry?.keywords).toContain('screen reader');
  });

  it('leaves the default provider and model to General so there is one place to change them', () => {
    render(<ChatSettings preferences={BASE_PREFS} busy={false} nativeAvailable onSave={vi.fn(async () => {})} />);
    expect(screen.getByRole('heading', { name: 'Chat' })).toBeVisible();
    expect(screen.queryByLabelText('Default provider')).toBeNull();
  });
});
