import { useEffect, useState } from 'react';

export const CHAT_SETTINGS_STORAGE_KEY = 'lmcode.chatSettings.v1';
export const CHAT_SETTINGS_CHANGED_EVENT = 'lmcode-chat-settings-changed';

export type SendShortcutMode = 'enter' | 'modEnter';
export type FollowUpBehavior = 'steer' | 'queue';
export type ToolCallsVisibility = 'all' | 'hideSuccessful' | 'zen';
export type ScreenReaderAnnouncements = 'status' | 'messages' | 'everything';

export interface ChatSettingsState {
  richTextComposer: boolean;
  sendShortcut: SendShortcutMode;
  showSkillsInSlashMenu: boolean;
  followUpBehavior: FollowUpBehavior;
  toolCallsInChat: ToolCallsVisibility;
  screenReaderAnnouncements: ScreenReaderAnnouncements;
  screenReaderWindowTitle: boolean;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettingsState = {
  richTextComposer: true,
  sendShortcut: 'enter',
  showSkillsInSlashMenu: true,
  followUpBehavior: 'steer',
  toolCallsInChat: 'all',
  screenReaderAnnouncements: 'status',
  screenReaderWindowTitle: false,
};

export const SEND_SHORTCUT_OPTIONS: readonly {
  id: SendShortcutMode;
  label: string;
}[] = [
  { id: 'enter', label: 'Enter' },
  { id: 'modEnter', label: 'Ctrl + Enter' },
];

export const FOLLOW_UP_BEHAVIOR_OPTIONS: readonly {
  id: FollowUpBehavior;
  label: string;
}[] = [
  { id: 'steer', label: 'Steer' },
  { id: 'queue', label: 'Queue' },
];

export const TOOL_CALLS_VISIBILITY_OPTIONS: readonly {
  id: ToolCallsVisibility;
  label: string;
}[] = [
  { id: 'all', label: 'Show all' },
  { id: 'hideSuccessful', label: 'Hide successful' },
  { id: 'zen', label: 'Zen' },
];

export const SCREEN_READER_ANNOUNCEMENTS_OPTIONS: readonly {
  id: ScreenReaderAnnouncements;
  label: string;
}[] = [
  { id: 'status', label: 'Status only' },
  { id: 'messages', label: 'Status and messages' },
  { id: 'everything', label: 'Everything' },
];

function sanitizeSendShortcut(value: unknown): SendShortcutMode {
  return value === 'modEnter' ? 'modEnter' : 'enter';
}

function sanitizeFollowUpBehavior(value: unknown): FollowUpBehavior {
  return value === 'queue' ? 'queue' : 'steer';
}

function sanitizeToolCallsVisibility(value: unknown): ToolCallsVisibility {
  if (value === 'hideSuccessful' || value === 'zen') return value;
  return 'all';
}

function sanitizeScreenReaderAnnouncements(value: unknown): ScreenReaderAnnouncements {
  if (value === 'messages' || value === 'everything') return value;
  return 'status';
}

function sanitizeChatSettings(value: unknown): ChatSettingsState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_CHAT_SETTINGS };
  }
  const raw = value as Record<string, unknown>;
  return {
    richTextComposer:
      typeof raw.richTextComposer === 'boolean'
        ? raw.richTextComposer
        : DEFAULT_CHAT_SETTINGS.richTextComposer,
    sendShortcut: sanitizeSendShortcut(raw.sendShortcut),
    showSkillsInSlashMenu:
      typeof raw.showSkillsInSlashMenu === 'boolean'
        ? raw.showSkillsInSlashMenu
        : DEFAULT_CHAT_SETTINGS.showSkillsInSlashMenu,
    followUpBehavior: sanitizeFollowUpBehavior(raw.followUpBehavior),
    toolCallsInChat: sanitizeToolCallsVisibility(raw.toolCallsInChat),
    screenReaderAnnouncements: sanitizeScreenReaderAnnouncements(raw.screenReaderAnnouncements),
    screenReaderWindowTitle:
      typeof raw.screenReaderWindowTitle === 'boolean'
        ? raw.screenReaderWindowTitle
        : DEFAULT_CHAT_SETTINGS.screenReaderWindowTitle,
  };
}

export function loadChatSettings(): ChatSettingsState {
  try {
    const raw = window.localStorage.getItem(CHAT_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHAT_SETTINGS };
    return sanitizeChatSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CHAT_SETTINGS };
  }
}

function persistChatSettings(next: ChatSettingsState) {
  try {
    window.localStorage.setItem(CHAT_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(CHAT_SETTINGS_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch errors in non-browser contexts.
  }
}

export function updateChatSettings(patch: Partial<ChatSettingsState>): ChatSettingsState {
  const current = loadChatSettings();
  const next = sanitizeChatSettings({ ...current, ...patch });
  persistChatSettings(next);
  return next;
}

export function useChatSettings(): ChatSettingsState {
  const [state, setState] = useState<ChatSettingsState>(loadChatSettings);

  useEffect(() => {
    const sync = () => setState(loadChatSettings());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === CHAT_SETTINGS_STORAGE_KEY) sync();
    };
    window.addEventListener(CHAT_SETTINGS_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHAT_SETTINGS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return state;
}
