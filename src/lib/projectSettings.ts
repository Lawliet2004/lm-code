import { useEffect, useState } from 'react';
import type { Project, RememberedTools } from './types';

export const PROJECT_SETTINGS_STORAGE_KEY = 'lmcode.projectSettings.v1';
export const PROJECT_SCRIPTS_STORAGE_KEY = 'lmcode.projectScripts.v1';
export const PROJECT_SETTINGS_CHANGED_EVENT = 'lmcode-project-settings-changed';
export const PROJECT_SCRIPTS_CHANGED_EVENT = 'lmcode-project-scripts-changed';

export type ProjectIconTone =
  | 'reasoning'
  | 'command'
  | 'read'
  | 'edit'
  | 'web'
  | 'tool';

export type ProjectIconPreset =
  | 'folder'
  | 'code'
  | 'terminal'
  | 'globe'
  | 'database'
  | 'cpu'
  | 'layers'
  | 'sparkles'
  | 'wrench'
  | 'shield'
  | 'book'
  | 'rocket';

export type ProjectIconConfig =
  | { kind: 'auto'; tone?: ProjectIconTone }
  | { kind: 'icon'; icon: ProjectIconPreset; tone?: ProjectIconTone }
  | { kind: 'image'; dataUrl: string; fileName?: string };

export type ProjectWorkspaceMode = 'current' | 'worktree' | 'ask';
export type ProjectGroupingRule = 'default' | 'separate' | 'parent';

export interface ProjectDefaultModel {
  instanceId: string;
  modelId?: string;
  providerId?: string | null;
  effort?: string;
  label?: string;
  driver?: string;
}

export interface ProjectSettingsRecord {
  icon?: ProjectIconConfig;
  pinned?: boolean;
  archived?: boolean;
  newThreadModel?: ProjectDefaultModel | null;
  newThreadTools?: Pick<RememberedTools, 'sources' | 'tools'> | null;
  newThreadWorkspace?: ProjectWorkspaceMode;
  groupingRule?: ProjectGroupingRule;
}

export type ProjectSettingsMap = Record<string, ProjectSettingsRecord>;

export interface ProjectActionItem {
  id: string;
  name: string;
  command: string;
  shortcut?: string;
  /** Also runs in every new worktree, before the agent starts. */
  setup?: boolean;
}

export const PROJECT_ICON_TONES: readonly { id: ProjectIconTone; label: string }[] = [
  { id: 'reasoning', label: 'Violet' },
  { id: 'command', label: 'Cobalt' },
  { id: 'read', label: 'Teal' },
  { id: 'edit', label: 'Amber' },
  { id: 'web', label: 'Cyan' },
  { id: 'tool', label: 'Slate' },
];

export const PROJECT_ICON_PRESETS: readonly { id: ProjectIconPreset; label: string }[] = [
  { id: 'folder', label: 'Folder' },
  { id: 'code', label: 'Code' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'globe', label: 'Globe' },
  { id: 'database', label: 'Database' },
  { id: 'cpu', label: 'CPU' },
  { id: 'layers', label: 'Layers' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'wrench', label: 'Tools' },
  { id: 'shield', label: 'Shield' },
  { id: 'book', label: 'Docs' },
  { id: 'rocket', label: 'Launch' },
];

const VALID_TONES = new Set<string>(PROJECT_ICON_TONES.map(t => t.id));
const VALID_PRESETS = new Set<string>(PROJECT_ICON_PRESETS.map(p => p.id));
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_DATA_URL_LENGTH = 360_000;

export function isSafeProjectIconDataUrl(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_IMAGE_DATA_URL_LENGTH &&
    SAFE_IMAGE_DATA_URL_RE.test(value)
  );
}

/** One or two uppercase characters: the first and last word, or the start of a single word. */
export function projectMonogram(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'PR';
  const words = cleaned.split(/[\s\-_./\\]+/).filter(Boolean);
  if (words.length >= 2) {
    const first = words[0].replace(/[^A-Za-z0-9]/g, '')[0] ?? words[0][0] ?? 'P';
    const last = words[words.length - 1];
    const second = last.replace(/[^A-Za-z0-9]/g, '')[0] ?? last[0] ?? 'R';
    return `${first}${second}`.toUpperCase();
  }
  const letters = cleaned.replace(/[^A-Za-z0-9]/g, '');
  if (letters.length >= 2) return letters.slice(0, 2).toUpperCase();
  if (letters.length === 1) return letters.toUpperCase();
  return cleaned.slice(0, 2).toUpperCase();
}

export function resolveProjectIconTone(
  projectId: string,
  config?: ProjectIconConfig,
): ProjectIconTone {
  if (config && (config.kind === 'auto' || config.kind === 'icon') && config.tone && VALID_TONES.has(config.tone)) {
    return config.tone;
  }
  // Each project keeps one colour, so rows from different folders are easy to tell apart.
  let hash = 0;
  for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PROJECT_ICON_TONES[hash % PROJECT_ICON_TONES.length].id;
}

function sanitizeIconConfig(value: unknown): ProjectIconConfig | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const tone = typeof raw.tone === 'string' && VALID_TONES.has(raw.tone)
    ? (raw.tone as ProjectIconTone)
    : undefined;
  if (raw.kind === 'image' && isSafeProjectIconDataUrl(raw.dataUrl as string | undefined)) {
    return {
      kind: 'image',
      dataUrl: raw.dataUrl as string,
      fileName: typeof raw.fileName === 'string' ? raw.fileName.slice(0, 80) : undefined,
    };
  }
  if (raw.kind === 'icon' && typeof raw.icon === 'string' && VALID_PRESETS.has(raw.icon)) {
    return { kind: 'icon', icon: raw.icon as ProjectIconPreset, tone };
  }
  if (raw.kind === 'auto') {
    return tone ? { kind: 'auto', tone } : { kind: 'auto' };
  }
  return undefined;
}

function sanitizeModelConfig(value: unknown): ProjectDefaultModel | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.instanceId !== 'string' || !raw.instanceId.trim()) return undefined;
  return {
    instanceId: raw.instanceId,
    modelId: typeof raw.modelId === 'string' ? raw.modelId : undefined,
    providerId: typeof raw.providerId === 'string' ? raw.providerId : raw.providerId === null ? null : undefined,
    effort: typeof raw.effort === 'string' ? raw.effort : undefined,
    label: typeof raw.label === 'string' ? raw.label : undefined,
    driver: typeof raw.driver === 'string' ? raw.driver : undefined,
  };
}

function sanitizeRecord(value: unknown): ProjectSettingsRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const record: ProjectSettingsRecord = {};
  const icon = sanitizeIconConfig(raw.icon);
  if (icon) record.icon = icon;
  if (typeof raw.pinned === 'boolean') record.pinned = raw.pinned;
  if (typeof raw.archived === 'boolean') record.archived = raw.archived;
  const selection = raw.newThreadTools as RememberedTools | undefined;
  if (Array.isArray(selection?.sources) && Array.isArray(selection.tools)
      && selection.sources.every(source => typeof source === 'string')
      && selection.tools.every(tool => typeof tool?.connectorId === 'string' && typeof tool?.toolName === 'string')) {
    record.newThreadTools = { sources: selection.sources, tools: selection.tools };
  }
  const model = sanitizeModelConfig(raw.newThreadModel);
  if (model !== undefined) record.newThreadModel = model;
  if (raw.newThreadWorkspace === 'current' || raw.newThreadWorkspace === 'worktree' || raw.newThreadWorkspace === 'ask') {
    record.newThreadWorkspace = raw.newThreadWorkspace;
  }
  if (raw.groupingRule === 'default' || raw.groupingRule === 'separate' || raw.groupingRule === 'parent') {
    record.groupingRule = raw.groupingRule;
  }
  return record;
}

export function loadProjectSettingsMap(): ProjectSettingsMap {
  try {
    const raw = window.localStorage.getItem(PROJECT_SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ProjectSettingsMap = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!id) continue;
      out[id] = sanitizeRecord(entry);
    }
    return out;
  } catch {
    return {};
  }
}

function persistProjectSettingsMap(map: ProjectSettingsMap) {
  try {
    window.localStorage.setItem(PROJECT_SETTINGS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(PROJECT_SETTINGS_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch errors in non-browser contexts.
  }
}

export function updateProjectSettings(
  projectId: string,
  patch: Partial<ProjectSettingsRecord>,
): ProjectSettingsMap {
  const current = loadProjectSettingsMap();
  const nextRecord = sanitizeRecord({ ...(current[projectId] ?? {}), ...patch });
  const next: ProjectSettingsMap = { ...current, [projectId]: nextRecord };
  persistProjectSettingsMap(next);
  return next;
}

export function removeProjectSettings(projectId: string): ProjectSettingsMap {
  const current = loadProjectSettingsMap();
  if (!(projectId in current)) return current;
  const next: ProjectSettingsMap = { ...current };
  delete next[projectId];
  persistProjectSettingsMap(next);
  return next;
}

export function useProjectSettings(): ProjectSettingsMap {
  const [map, setMap] = useState<ProjectSettingsMap>(loadProjectSettingsMap);

  useEffect(() => {
    const sync = () => setMap(loadProjectSettingsMap());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PROJECT_SETTINGS_STORAGE_KEY) sync();
    };
    window.addEventListener(PROJECT_SETTINGS_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PROJECT_SETTINGS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return map;
}

export function sortAndFilterProjects(
  projects: readonly Project[],
  settingsMap: ProjectSettingsMap,
  options?: { includeArchived?: boolean; keepId?: string | null },
): Project[] {
  const includeArchived = options?.includeArchived ?? false;
  const keepId = options?.keepId ?? null;
  const visible = includeArchived
    ? [...projects]
    : projects.filter(p => !settingsMap[p.id]?.archived || p.id === keepId);
  return visible
    .map((project, index) => ({
      project,
      index,
      pinned: Boolean(settingsMap[project.id]?.pinned),
    }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.index - b.index)
    .map(entry => entry.project);
}

export function loadProjectActions(workspacePath: string): ProjectActionItem[] {
  if (!workspacePath) return [];
  try {
    const raw = window.localStorage.getItem(PROJECT_SCRIPTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const list = (parsed as Record<string, unknown>)[workspacePath];
    if (!Array.isArray(list)) return [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map(item => ({
        id: typeof item.id === 'string' && item.id ? item.id : `action-${Math.random().toString(36).slice(2, 9)}`,
        name: typeof item.name === 'string' ? item.name : '',
        command: typeof item.command === 'string' ? item.command : '',
        shortcut: typeof item.shortcut === 'string' && item.shortcut.trim() ? item.shortcut.trim() : undefined,
        ...(item.setup === true && { setup: true }),
      }))
      .filter(item => item.name.trim() && item.command.trim());
  } catch {
    return [];
  }
}

export function saveProjectActions(workspacePath: string, actions: ProjectActionItem[]) {
  if (!workspacePath) return;
  try {
    const raw = window.localStorage.getItem(PROJECT_SCRIPTS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, ProjectActionItem[]>) : {};
    parsed[workspacePath] = actions;
    window.localStorage.setItem(PROJECT_SCRIPTS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(PROJECT_SCRIPTS_CHANGED_EVENT, { detail: { workspacePath } }));
  } catch {
    // Ignore event dispatch errors.
  }
}

export function removeProjectActions(workspacePath: string) {
  if (!workspacePath) return;
  try {
    const raw = window.localStorage.getItem(PROJECT_SCRIPTS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ProjectActionItem[]>;
    if (!(workspacePath in parsed)) return;
    delete parsed[workspacePath];
    window.localStorage.setItem(PROJECT_SCRIPTS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  try {
    window.dispatchEvent(new CustomEvent(PROJECT_SCRIPTS_CHANGED_EVENT, { detail: { workspacePath } }));
  } catch {
    // Ignore event dispatch errors.
  }
}

/** Convert an uploaded raster image into a compact safe square data URL. */
export async function readProjectIconFile(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, WebP, or GIF image.');
  }
  if (file.size > 4 * 1024 * 1024) {
    throw new Error('Image must be 4 MB or smaller.');
  }
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image file.'));
    };
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });

  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    if (!isSafeProjectIconDataUrl(rawDataUrl)) {
      throw new Error('Image is too large to store locally.');
    }
    return rawDataUrl;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = rawDataUrl;
    });
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    const minSide = Math.min(img.width || size, img.height || size);
    const sx = Math.max(0, ((img.width || size) - minSide) / 2);
    const sy = Math.max(0, ((img.height || size) - minSide) / 2);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
    const resized = canvas.toDataURL('image/png');
    if (isSafeProjectIconDataUrl(resized)) return resized;
  } catch {
    // Fall back to the validated raw data URL below.
  }
  if (!isSafeProjectIconDataUrl(rawDataUrl)) {
    throw new Error('Image is too large to store locally.');
  }
  return rawDataUrl;
}
