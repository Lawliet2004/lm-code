import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('keeps instructions being typed when app data reloads with the same values', async () => {
    const user = userEvent.setup();
    const page = (preferences: typeof BASE_PREFS) => <ChatSettings preferences={preferences} busy={false} nativeAvailable onSave={vi.fn(async () => {})} />;
    const view = render(page(BASE_PREFS));
    await user.click(screen.getByRole('button', { name: /generation/i }));
    const prompt = screen.getByLabelText('Custom system instructions');
    await user.clear(prompt);
    await user.type(prompt, 'Answer briefly');
    view.rerender(page({ ...BASE_PREFS }));
    expect(prompt).toHaveValue('Answer briefly');
    view.rerender(page({ ...BASE_PREFS, systemPrompt: 'Saved elsewhere' }));
    expect(prompt).toHaveValue('Saved elsewhere');
  });

  it('renders Composer, Follow-ups, Activity, and Screen reader sections matching the reference layout', async () => {
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Composer' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Follow-ups' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Screen reader' })).toBeVisible();

    expect(screen.getByRole('switch', { name: 'Rich text composer' })).toBeChecked();
    expect(screen.getByLabelText('Send shortcut')).toHaveValue('enter');
    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('switch', { name: 'Show skills in slash menu' })).toBeChecked();

    expect(screen.getByLabelText('Follow-up behavior')).toHaveValue('steer');
    expect(screen.getByLabelText('Tool calls in chat')).toHaveValue('all');
    expect(screen.getByLabelText('Screen reader announcements')).toHaveValue('status');
    expect(screen.getByRole('switch', { name: 'Screen reader window title' })).not.toBeChecked();

    expect(await screen.findByLabelText('Response presentation')).toBeVisible();
  });

  it('toggles the Advanced row inside Composer and persists all chat preferences', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole('switch', { name: 'Rich text composer' }));
    fireEvent.change(screen.getByLabelText('Send shortcut'), { target: { value: 'modEnter' } });
    await user.click(screen.getByRole('switch', { name: 'Show skills in slash menu' }));
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.queryByRole('switch', { name: 'Show skills in slash menu' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Follow-up behavior'), { target: { value: 'queue' } });
    fireEvent.change(screen.getByLabelText('Tool calls in chat'), { target: { value: 'zen' } });
    fireEvent.change(screen.getByLabelText('Screen reader announcements'), {
      target: { value: 'everything' },
    });
    await user.click(screen.getByRole('switch', { name: 'Screen reader window title' }));

    expect(loadChatSettings()).toEqual({
      richTextComposer: false,
      sendShortcut: 'modEnter',
      showSkillsInSlashMenu: false,
      followUpBehavior: 'queue',
      toolCallsInChat: 'zen',
      screenReaderAnnouncements: 'everything',
      screenReaderWindowTitle: true,
    });

    unmount();
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole('switch', { name: 'Rich text composer' })).not.toBeChecked();
    expect(screen.getByLabelText('Send shortcut')).toHaveValue('modEnter');
    expect(screen.getByRole('switch', { name: 'Show skills in slash menu' })).not.toBeChecked();
    expect(screen.getByLabelText('Follow-up behavior')).toHaveValue('queue');
    expect(screen.getByLabelText('Tool calls in chat')).toHaveValue('zen');
    expect(screen.getByLabelText('Screen reader announcements')).toHaveValue('everything');
    expect(screen.getByRole('switch', { name: 'Screen reader window title' })).toBeChecked();
  });

  it('keeps API generation defaults accessible and saves changes', async () => {
    const onSave = vi.fn(async () => {});
    const user = userEvent.setup();
    render(
      <ChatSettings
        preferences={BASE_PREFS}
        busy={false}
        nativeAvailable
        onSave={onSave}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Generation defaults (API providers)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.change(screen.getByLabelText('Temperature'), { target: { value: '0.4' } });
    await user.click(screen.getByRole('button', { name: 'Save defaults' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0.4 }));
    expect(await screen.findByText('Chat generation defaults saved.')).toBeVisible();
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
