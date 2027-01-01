import { useEffect, useState } from 'react';
import { loadProjectSettingsMap, type ProjectDefaultModel, type ProjectWorkspaceMode } from './projectSettings';
import type { AccessMode } from './types';

export const THREAD_SETTINGS_STORAGE_KEY = 'lmcode.threadSettings.v1';
export const THREAD_SETTINGS_CHANGED_EVENT = 'lmcode-thread-settings-changed';

export type ResponseStreamingMode = 'paragraphs' | 'token' | 'complete';
export type TextGenerationTier = 'standard' | 'fast';

export interface TextGenerationModelConfig extends ProjectDefaultModel {
  tier?: TextGenerationTier;
}

export interface ThreadScopedSettings {
  cloneIntoHostFolders: boolean;
  /** Where a new thread works: the project folder, a worktree of its own, or a question each time. */
  newThreadWorkspace: ProjectWorkspaceMode;
  newThreadPermissions: AccessMode | null;
  /** Starts new threads while the usual account has no usage left. */
  fallbackModel: ProjectDefaultModel | null;
  autoSettleMerged: boolean;
  autoSettleInactive: boolean;
  autoSettleInactiveDays: number;
  keepThreadsWithPr: boolean;
  textGenerationModel: TextGenerationModelConfig | null;
  autoGenerateTitles: boolean;
  maxTitleLength: number;
  titleInstructions: string;
  responseStreaming: ResponseStreamingMode;
  /** A suggestion for the next message, in the empty message box. */
  suggestNext: boolean;
}

export type ThreadScopedKey = keyof ThreadScopedSettings;
export type ThreadProjectOverride = Partial<ThreadScopedSettings>;

export interface ThreadSettingsState {
  /** Raised when a saved value would now mean something else. */
  version: number;
  addProjectStartsIn: string;
  resumeAfterUsageLimits: boolean;
  snoozeUntilLimitsReset: boolean;
  defaults: ThreadScopedSettings;
  overrides: Record<string, ThreadProjectOverride>;
}

export const DEFAULT_THREAD_SCOPED_SETTINGS: ThreadScopedSettings = {
  cloneIntoHostFolders: false,
  newThreadWorkspace: 'current',
  newThreadPermissions: null,
  fallbackModel: null,
  autoSettleMerged: true,
  autoSettleInactive: true,
  autoSettleInactiveDays: 7,
  keepThreadsWithPr: false,
  textGenerationModel: null,
  autoGenerateTitles: true,
  maxTitleLength: 60,
  titleInstructions: '',
  responseStreaming: 'token',
  suggestNext: false,
};

const VERSION = 3;

export const DEFAULT_THREAD_SETTINGS: ThreadSettingsState = {
  version: VERSION,
  addProjectStartsIn: '',
  resumeAfterUsageLimits: false,
  snoozeUntilLimitsReset: false,
  defaults: { ...DEFAULT_THREAD_SCOPED_SETTINGS },
  overrides: {},
};

export const RESPONSE_STREAMING_OPTIONS: readonly {
  id: ResponseStreamingMode;
  label: string;
  description: string;
}[] = [
  {
    id: 'token',
    label: 'Stream as it arrives',
    description: 'Text appears while it is being written.',
  },
  {
    id: 'paragraphs',
    label: 'Show finished paragraphs',
    description: 'Each paragraph or code block appears as soon as it is complete.',
  },
  {
    id: 'complete',
    label: 'Show when finished',
    description: 'Wait until the full response completes before displaying it.',
  },
];

function sanitizeAccessMode(value: unknown): AccessMode | null | undefined {
  if (value === null) return null;
  if (value === 'ask' || value === 'autoApprove' || value === 'fullAccess') {
    return value;
  }
  return undefined;
}

function sanitizeStreamingMode(value: unknown): ResponseStreamingMode | undefined {
  if (value === 'paragraphs' || value === 'token' || value === 'complete') {
    return value;
  }
  return undefined;
}

function sanitizeTier(value: unknown): TextGenerationTier | undefined {
  if (value === 'standard' || value === 'fast') return value;
  return undefined;
}

function sanitizeInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function sanitizeTextGenModel(value: unknown): TextGenerationModelConfig | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.instanceId !== 'string' || !raw.instanceId.trim()) return undefined;
  const tier = sanitizeTier(raw.tier);
  return {
    instanceId: raw.instanceId,
    modelId: typeof raw.modelId === 'string' ? raw.modelId : undefined,
    providerId:
      typeof raw.providerId === 'string'
        ? raw.providerId
        : raw.providerId === null
          ? null
          : undefined,
    effort: typeof raw.effort === 'string' ? raw.effort : undefined,
    label: typeof raw.label === 'string' ? raw.label : undefined,
    driver: typeof raw.driver === 'string' ? raw.driver : undefined,
    ...(tier ? { tier } : {}),
  };
}

function sanitizeScopedPartial(value: unknown): ThreadProjectOverride {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const out: ThreadProjectOverride = {};
  if (typeof raw.cloneIntoHostFolders === 'boolean') {
    out.cloneIntoHostFolders = raw.cloneIntoHostFolders;
  }
  if (raw.newThreadWorkspace === 'current' || raw.newThreadWorkspace === 'worktree' || raw.newThreadWorkspace === 'ask') {
    out.newThreadWorkspace = raw.newThreadWorkspace;
  }
  const permissions = sanitizeAccessMode(raw.newThreadPermissions);
  if (permissions !== undefined) {
    out.newThreadPermissions = permissions;
  }
  const fallback = sanitizeTextGenModel(raw.fallbackModel);
  if (fallback !== undefined) {
    out.fallbackModel = fallback;
  }
  if (typeof raw.autoSettleMerged === 'boolean') {
    out.autoSettleMerged = raw.autoSettleMerged;
  }
  if (typeof raw.autoSettleInactive === 'boolean') {
    out.autoSettleInactive = raw.autoSettleInactive;
  }
  const inactiveDays = sanitizeInt(raw.autoSettleInactiveDays, 1, 365);
  if (inactiveDays !== undefined) {
    out.autoSettleInactiveDays = inactiveDays;
  }
  if (typeof raw.keepThreadsWithPr === 'boolean') {
    out.keepThreadsWithPr = raw.keepThreadsWithPr;
  }
  const model = sanitizeTextGenModel(raw.textGenerationModel);
  if (model !== undefined) {
    out.textGenerationModel = model;
  }
  if (typeof raw.autoGenerateTitles === 'boolean') {
    out.autoGenerateTitles = raw.autoGenerateTitles;
  }
  const maxLen = sanitizeInt(raw.maxTitleLength, 16, 160);
  if (maxLen !== undefined) {
    out.maxTitleLength = maxLen;
  }
  if (typeof raw.titleInstructions === 'string') {
    out.titleInstructions = raw.titleInstructions.slice(0, 2000);
  }
  if (typeof raw.suggestNext === 'boolean') {
    out.suggestNext = raw.suggestNext;
  }
  const streaming = sanitizeStreamingMode(raw.responseStreaming);
  if (streaming !== undefined) {
    out.responseStreaming = streaming;
  }
  return out;
}

/** Until version 3 this choice was kept with the project's other settings. */
function earlierWorkspaceChoices(): Record<string, ThreadProjectOverride> {
  return Object.fromEntries(Object.entries(loadProjectSettingsMap()).flatMap(([id, saved]) =>
    saved.newThreadWorkspace && saved.newThreadWorkspace !== 'current' ? [[id, { newThreadWorkspace: saved.newThreadWorkspace }]] : []));
}

function sanitizeState(value: unknown): ThreadSettingsState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      ...DEFAULT_THREAD_SETTINGS,
      defaults: { ...DEFAULT_THREAD_SCOPED_SETTINGS },
      overrides: earlierWorkspaceChoices(),
    };
  }
  const raw = value as Record<string, unknown>;
  const defaults = {
    ...DEFAULT_THREAD_SCOPED_SETTINGS,
    ...sanitizeScopedPartial(raw.defaults),
    // Version 1 saved every default and showed answers as they arrived whatever it said.
    ...(raw.version === undefined && { responseStreaming: DEFAULT_THREAD_SCOPED_SETTINGS.responseStreaming }),
  };
  const overrides: Record<string, ThreadProjectOverride> = typeof raw.version === 'number' && raw.version >= 3 ? {} : earlierWorkspaceChoices();
  if (raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
    for (const [projectId, entry] of Object.entries(raw.overrides as Record<string, unknown>)) {
      if (!projectId) continue;
      const cleaned = sanitizeScopedPartial(entry);
      if (Object.keys(cleaned).length > 0) {
        overrides[projectId] = { ...overrides[projectId], ...cleaned };
      }
    }
  }
  return {
    version: VERSION,
    addProjectStartsIn: typeof raw.addProjectStartsIn === 'string' ? raw.addProjectStartsIn.slice(0, 512) : '',
    resumeAfterUsageLimits: Boolean(raw.resumeAfterUsageLimits),
    snoozeUntilLimitsReset: Boolean(raw.snoozeUntilLimitsReset),
    defaults,
    overrides,
  };
}

export function loadThreadSettings(): ThreadSettingsState {
  try {
    const raw = window.localStorage.getItem(THREAD_SETTINGS_STORAGE_KEY);
    if (!raw) return sanitizeState(null);
    return sanitizeState(JSON.parse(raw));
  } catch {
    return sanitizeState(null);
  }
}

function persistThreadSettings(next: ThreadSettingsState) {
  try {
    window.localStorage.setItem(THREAD_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(THREAD_SETTINGS_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch errors in non-browser contexts.
  }
}

export function updateGlobalThreadSettings(
  patch: Partial<Pick<ThreadSettingsState, 'addProjectStartsIn' | 'resumeAfterUsageLimits' | 'snoozeUntilLimitsReset'>>,
): ThreadSettingsState {
  const current = loadThreadSettings();
  const next = sanitizeState({ ...current, ...patch });
  persistThreadSettings(next);
  return next;
}

export function updateScopedThreadSetting<K extends ThreadScopedKey>(
  projectId: string | null,
  key: K,
  value: ThreadScopedSettings[K],
): ThreadSettingsState {
  const current = loadThreadSettings();
  if (!projectId) {
    const next = sanitizeState({
      ...current,
      defaults: { ...current.defaults, [key]: value },
    });
    persistThreadSettings(next);
    return next;
  }
  const existing = { ...(current.overrides[projectId] ?? {}), [key]: value };
  const next = sanitizeState({
    ...current,
    overrides: {
      ...current.overrides,
      [projectId]: existing,
    },
  });
  persistThreadSettings(next);
  return next;
}

export function resetScopedThreadSetting<K extends ThreadScopedKey>(
  projectId: string,
  key: K,
): ThreadSettingsState {
  const current = loadThreadSettings();
  const projectOverride = current.overrides[projectId];
  if (!projectOverride || !(key in projectOverride)) return current;
  const nextOverride: ThreadProjectOverride = { ...projectOverride };
  delete nextOverride[key];
  const nextOverrides = { ...current.overrides };
  if (Object.keys(nextOverride).length === 0) {
    delete nextOverrides[projectId];
  } else {
    nextOverrides[projectId] = nextOverride;
  }
  const next = sanitizeState({ ...current, overrides: nextOverrides });
  persistThreadSettings(next);
  return next;
}

export function resetThreadTextGenerationOverrides(projectId: string): ThreadSettingsState {
  const current = loadThreadSettings();
  const projectOverride = current.overrides[projectId];
  if (!projectOverride) return current;
  const nextOverride: ThreadProjectOverride = { ...projectOverride };
  delete nextOverride.textGenerationModel;
  delete nextOverride.autoGenerateTitles;
  delete nextOverride.maxTitleLength;
  delete nextOverride.titleInstructions;
  delete nextOverride.responseStreaming;
  const nextOverrides = { ...current.overrides };
  if (Object.keys(nextOverride).length === 0) {
    delete nextOverrides[projectId];
  } else {
    nextOverrides[projectId] = nextOverride;
  }
  const next = sanitizeState({ ...current, overrides: nextOverrides });
  persistThreadSettings(next);
  return next;
}

export function resolveThreadSettings(
  state: ThreadSettingsState,
  projectId: string | null,
): ThreadScopedSettings {
  if (!projectId) return state.defaults;
  const override = state.overrides[projectId];
  if (!override) return state.defaults;
  return { ...state.defaults, ...override };
}

export function isThreadSettingOverridden(
  state: ThreadSettingsState,
  projectId: string | null,
  key: ThreadScopedKey,
): boolean {
  if (!projectId) return false;
  const override = state.overrides[projectId];
  return Boolean(override && key in override);
}

export function useThreadSettings(): ThreadSettingsState {
  const [state, setState] = useState<ThreadSettingsState>(loadThreadSettings);

  useEffect(() => {
    const sync = () => setState(loadThreadSettings());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THREAD_SETTINGS_STORAGE_KEY) sync();
    };
    window.addEventListener(THREAD_SETTINGS_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THREAD_SETTINGS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return state;
}
