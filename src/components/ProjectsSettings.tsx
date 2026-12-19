import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { confirm, open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  ChevronDown,
  FolderPlus,
  Gauge,
  Info,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { conversationProjectId } from '../lib/projects';
import {
  PROJECT_ICON_PRESETS,
  PROJECT_ICON_TONES,
  PROJECT_SCRIPTS_CHANGED_EVENT,
  loadProjectActions,
  readProjectIconFile,
  removeProjectActions,
  removeProjectSettings,
  saveProjectActions,
  updateProjectSettings,
  useProjectSettings,
  type ProjectActionItem,
  type ProjectDefaultModel,
  type ProjectGroupingRule,
  type ProjectIconConfig,
  type ProjectIconPreset,
  type ProjectIconTone,
  type ProjectWorkspaceMode,
} from '../lib/projectSettings';
import {
  COMPACT_EFFORT_LABELS,
  EFFORT_LABELS,
  computeAccountBadges,
  formatCompactModelName,
  formatDriverLabel,
  listBuiltInDefaultModelOptions,
  resolveApiProviderBrand,
  resolveDefaultProviderSummary,
} from '../lib/providerHub';
import type {
  ModelSelection,
  Project,
  ProviderConnection,
  WorkspaceIndex,
} from '../lib/types';
import { ProjectIconBadge, ProjectPresetGlyph } from './ProjectIconBadge';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import './ProjectsSettings.css';

type OpenPopover = 'project' | 'env' | 'icon' | 'model' | 'effort' | null;
type EnvironmentScope = 'all' | 'local';

function newId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall back below when randomUUID is unavailable.
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function describeProjectIcon(config?: ProjectIconConfig): string {
  if (!config || config.kind === 'auto') return 'Automatic';
  if (config.kind === 'image') return config.fileName || 'Custom image';
  const preset = PROJECT_ICON_PRESETS.find(item => item.id === config.icon);
  return preset ? `${preset.label} icon` : 'Custom icon';
}

function checkoutHostLabel(): string {
  return 'Local checkout';
}

function effortLabel(effort: string | undefined, compact = true): string {
  if (!effort) return 'Default';
  if (compact) return COMPACT_EFFORT_LABELS[effort] || EFFORT_LABELS[effort] || effort;
  return EFFORT_LABELS[effort] || effort;
}

export interface ProjectsSettingsProps {
  projects: Project[];
  activeProjectId: string | null;
  activeProjectPath?: string;
  workspaceIndex?: WorkspaceIndex;
  onWorkspaceChange?: (index: WorkspaceIndex) => void;
  onDeleteConversations?: (ids: string[]) => Promise<void> | void;
  onChooseWorkspace: (path: string) => Promise<string>;
  onOpenGit?: () => void;
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
}

export function ProjectsSettings({
  projects,
  activeProjectId,
  activeProjectPath,
  workspaceIndex,
  onWorkspaceChange,
  onDeleteConversations,
  onChooseWorkspace,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
}: ProjectsSettingsProps) {
  const settingsMap = useProjectSettings();

  const initialProjectId = useMemo(() => {
    if (activeProjectId && projects.some(p => p.id === activeProjectId)) return activeProjectId;
    if (activeProjectPath) {
      const byPath = projects.find(p => p.path === activeProjectPath);
      if (byPath) return byPath.id;
    }
    return projects[0]?.id ?? null;
  }, [activeProjectId, activeProjectPath, projects]);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId);
  const [envScope, setEnvScope] = useState<EnvironmentScope>('all');
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);

  const selectedProject = useMemo(
    () =>
      projects.find(p => p.id === selectedProjectId) ??
      projects.find(p => p.id === activeProjectId) ??
      projects[0] ??
      null,
    [projects, selectedProjectId, activeProjectId],
  );

  useEffect(() => {
    if (!selectedProject && projects[0]) {
      setSelectedProjectId(projects[0].id);
    } else if (selectedProjectId && !projects.some(p => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0]?.id ?? null);
    }
  }, [projects, selectedProject, selectedProjectId]);

  const projectSettings = selectedProject ? settingsMap[selectedProject.id] ?? {} : {};
  const [nameDraft, setNameDraft] = useState(selectedProject?.name ?? '');
  const [savingName, setSavingName] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [error, setError] = useState('');

  // Project actions (shared with ThreadDetails via lmcode.projectScripts.v1).
  const [actions, setActions] = useState<ProjectActionItem[]>(() =>
    selectedProject ? loadProjectActions(selectedProject.path) : [],
  );
  const [actionEditorOpen, setActionEditorOpen] = useState(false);
  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [actionName, setActionName] = useState('');
  const [actionCommand, setActionCommand] = useState('');
  const [actionShortcut, setActionShortcut] = useState('');

  const pageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNameDraft(selectedProject?.name ?? '');
    setActions(selectedProject ? loadProjectActions(selectedProject.path) : []);
    setActionEditorOpen(false);
    setEditingActionId(null);
    setActionName('');
    setActionCommand('');
    setActionShortcut('');
    setOpenPopover(null);
    setError('');
  }, [selectedProject?.id, selectedProject?.path]);

  useEffect(() => {
    if (selectedProject && document.activeElement?.id !== 'projects-name-input') {
      setNameDraft(selectedProject.name);
    }
  }, [selectedProject?.name]);

  useEffect(() => {
    if (!selectedProject) return;
    const targetPath = selectedProject.path;
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ workspacePath?: string }>).detail;
      if (!detail?.workspacePath || detail.workspacePath === targetPath) {
        setActions(loadProjectActions(targetPath));
      }
    };
    window.addEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync);
  }, [selectedProject?.path]);

  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.projects-popover-anchor')) return;
      setOpenPopover(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openPopover]);

  // Provider & model options for the "New threads" card.
  const snapshot = providerHub?.snapshot;
  const connectedInstances = useMemo(() => {
    const config = snapshot?.config;
    const statuses = snapshot?.statuses ?? [];
    if (!config) return [];
    return config.instances
      .map(instance => {
        const status = statuses.find(s => s.instanceId === instance.id);
        return {
          instance,
          status,
          name: instance.displayName.trim() || status?.displayName?.trim() || formatDriverLabel(instance.driver),
          driver: instance.driver,
          models: (status?.models ?? []).filter(m => !m.hidden && !m.isCustom),
        };
      })
      .filter(entry => entry.instance.enabled && (entry.status?.connected || entry.models.length > 0));
  }, [snapshot]);

  const accountBadges = useMemo(
    () =>
      computeAccountBadges(
        connectedInstances.map(item => ({
          id: item.instance.id,
          driver: item.driver,
          name: item.name,
        })),
      ),
    [connectedInstances],
  );

  const builtInModelOptions = useMemo(
    () => listBuiltInDefaultModelOptions(providers, preferredModel, runtimeModelPath),
    [providers, preferredModel, runtimeModelPath],
  );

  const globalDefaultSummary = useMemo(
    () =>
      resolveDefaultProviderSummary({
        config: snapshot?.config,
        statuses: snapshot?.statuses,
        providers,
        preferredModel,
        runtimeModelPath,
      }),
    [snapshot?.config, snapshot?.statuses, providers, preferredModel, runtimeModelPath],
  );

  const effectiveModelDisplay = useMemo(() => {
    const override = projectSettings.newThreadModel;
    if (override) {
      if (override.instanceId === 'lmcode') {
        const provider = override.providerId
          ? providers?.find(p => p.id === override.providerId)
          : undefined;
        const driver = override.providerId ? resolveApiProviderBrand(provider) : 'lmcode';
        const fallbackLabel = override.modelId || override.label || 'Local model';
        return {
          label: formatCompactModelName(override.label || fallbackLabel),
          driver,
          badge: null as string | null,
          effort: override.effort ?? '',
          supportedEfforts: [] as string[],
          isOverride: true,
        };
      }
      const account = connectedInstances.find(item => item.instance.id === override.instanceId);
      const modelInfo = account?.models.find(m => m.id === override.modelId)
        ?? account?.models.find(m => m.isDefault)
        ?? account?.models[0];
      const rawName = modelInfo?.name || override.label || override.modelId || account?.name || override.instanceId;
      return {
        label: formatCompactModelName(rawName),
        driver: account?.driver ?? override.driver ?? override.instanceId,
        badge: account ? accountBadges.get(account.instance.id) ?? null : null,
        effort: override.effort ?? account?.instance.reasoningEffort ?? modelInfo?.defaultEffort ?? '',
        supportedEfforts: modelInfo?.supportedEfforts ?? [],
        isOverride: true,
      };
    }

    if (!globalDefaultSummary.isBuiltIn) {
      const account = connectedInstances.find(item => item.instance.id === globalDefaultSummary.instanceId);
      const modelInfo = account?.models.find(m => m.id === globalDefaultSummary.modelId)
        ?? account?.models.find(m => m.isDefault)
        ?? account?.models[0];
      return {
        label: formatCompactModelName(globalDefaultSummary.modelLabel),
        driver: account?.driver ?? globalDefaultSummary.instanceId,
        badge: account ? accountBadges.get(account.instance.id) ?? null : null,
        effort: account?.instance.reasoningEffort ?? modelInfo?.defaultEffort ?? '',
        supportedEfforts: modelInfo?.supportedEfforts ?? [],
        isOverride: false,
      };
    }

    const activeProvider = preferredModel?.providerId
      ? providers?.find(p => p.id === preferredModel.providerId)
      : undefined;
    return {
      label: formatCompactModelName(globalDefaultSummary.modelLabel),
      driver: preferredModel?.providerId ? resolveApiProviderBrand(activeProvider) : 'lmcode',
      badge: null as string | null,
      effort: '',
      supportedEfforts: [] as string[],
      isOverride: false,
    };
  }, [
    projectSettings.newThreadModel,
    globalDefaultSummary,
    connectedInstances,
    accountBadges,
    providers,
    preferredModel,
  ]);

  async function commitProjectName() {
    if (!selectedProject || savingName) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(selectedProject.name);
      return;
    }
    if (trimmed === selectedProject.name) return;
    setSavingName(true);
    setError('');
    try {
      const updatedProject: Project = { ...selectedProject, name: trimmed };
      if (nativeAvailable && typeof api.saveProject === 'function') {
        const nextIndex = await api.saveProject(updatedProject);
        onWorkspaceChange?.(nextIndex);
      } else if (workspaceIndex && onWorkspaceChange) {
        onWorkspaceChange({
          ...workspaceIndex,
          projects: workspaceIndex.projects.map(p => (p.id === selectedProject.id ? updatedProject : p)),
        });
      }
    } catch (e) {
      setError(errorMessage(e));
      setNameDraft(selectedProject.name);
    } finally {
      setSavingName(false);
    }
  }

  function updateIcon(nextIcon: ProjectIconConfig) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { icon: nextIcon });
  }

  async function handleIconFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !selectedProject) return;
    setError('');
    try {
      const dataUrl = await readProjectIconFile(file);
      updateIcon({ kind: 'image', dataUrl, fileName: file.name });
      setOpenPopover(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function handleTogglePin(nextPinned: boolean) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { pinned: nextPinned });
  }

  function handleToggleArchive() {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { archived: !projectSettings.archived });
  }

  function handleSelectProjectModel(selection: ProjectDefaultModel | null) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { newThreadModel: selection });
    setOpenPopover(null);
  }

  function handleSelectEffort(nextEffort: string) {
    if (!selectedProject) return;
    const base: ProjectDefaultModel = projectSettings.newThreadModel ?? {
      instanceId: globalDefaultSummary.instanceId,
      modelId: globalDefaultSummary.modelId,
      providerId: globalDefaultSummary.isBuiltIn ? preferredModel?.providerId ?? null : null,
      label: globalDefaultSummary.modelLabel,
      driver: effectiveModelDisplay.driver,
    };
    updateProjectSettings(selectedProject.id, {
      newThreadModel: { ...base, effort: nextEffort },
    });
    setOpenPopover(null);
  }

  function handleWorkspaceModeChange(mode: ProjectWorkspaceMode) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { newThreadWorkspace: mode });
  }

  function handleGroupingRuleChange(rule: ProjectGroupingRule) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { groupingRule: rule });
  }

  function openNewActionForm() {
    setEditingActionId(null);
    setActionName('');
    setActionCommand('');
    setActionShortcut('');
    setActionEditorOpen(true);
  }

  function openEditActionForm(item: ProjectActionItem) {
    setEditingActionId(item.id);
    setActionName(item.name);
    setActionCommand(item.command);
    setActionShortcut(item.shortcut ?? '');
    setActionEditorOpen(true);
  }

  function handleSaveAction(event: FormEvent) {
    event.preventDefault();
    if (!selectedProject) return;
    const name = actionName.trim();
    const command = actionCommand.trim();
    const shortcut = actionShortcut.trim() || undefined;
    if (!name || !command) return;
    const next = editingActionId
      ? actions.map(item => (item.id === editingActionId ? { ...item, name, command, shortcut } : item))
      : [...actions, { id: newId('action'), name, command, shortcut }];
    setActions(next);
    saveProjectActions(selectedProject.path, next);
    setActionEditorOpen(false);
    setEditingActionId(null);
    setActionName('');
    setActionCommand('');
    setActionShortcut('');
  }

  function handleDeleteAction(id: string) {
    if (!selectedProject) return;
    const next = actions.filter(item => item.id !== id);
    setActions(next);
    saveProjectActions(selectedProject.path, next);
    if (editingActionId === id) {
      setActionEditorOpen(false);
      setEditingActionId(null);
    }
  }

  async function handleAddProjectFolder() {
    if (!nativeAvailable || addingProject) return;
    setAddingProject(true);
    setError('');
    try {
      const picked = await open({ directory: true, multiple: false, title: 'Select Project Folder' });
      if (!picked || typeof picked !== 'string') return;
      const newIdValue = await onChooseWorkspace(picked);
      if (newIdValue) setSelectedProjectId(newIdValue);
      setOpenPopover(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAddingProject(false);
    }
  }

  async function handleRemoveProject() {
    if (!selectedProject || removing) return;
    const project = selectedProject;
    const chatIds = workspaceIndex
      ? Object.keys(workspaceIndex.tasks).filter(
          convId => conversationProjectId(workspaceIndex, convId) === project.id,
        )
      : [];
    const message = `Remove "${project.name}"?\n\nDeletes the project entry${chatIds.length ? ` and its ${chatIds.length} thread${chatIds.length === 1 ? '' : 's'}` : ''}. Files on disk are not touched.`;
    const approved = nativeAvailable
      ? await confirm(message, { title: 'Remove project?', kind: 'warning' })
      : window.confirm(message);
    if (!approved) return;

    setRemoving(true);
    setError('');
    try {
      if (nativeAvailable && typeof api.removeProject === 'function') {
        const nextIndex = await api.removeProject(project.id);
        await onDeleteConversations?.(chatIds);
        onWorkspaceChange?.(nextIndex);
        const remaining = nextIndex.projects[0]?.id ?? null;
        setSelectedProjectId(remaining);
      } else if (workspaceIndex && onWorkspaceChange) {
        await onDeleteConversations?.(chatIds);
        const nextProjects = workspaceIndex.projects.filter(p => p.id !== project.id);
        const nextTasks = { ...workspaceIndex.tasks };
        for (const id of chatIds) delete nextTasks[id];
        onWorkspaceChange({
          ...workspaceIndex,
          projects: nextProjects,
          tasks: nextTasks,
          lastProjectId: workspaceIndex.lastProjectId === project.id ? null : workspaceIndex.lastProjectId,
        });
        setSelectedProjectId(nextProjects[0]?.id ?? null);
      }
      removeProjectSettings(project.id);
      removeProjectActions(project.path);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRemoving(false);
    }
  }

  const currentIcon = projectSettings.icon;
  const currentTone: ProjectIconTone =
    currentIcon && (currentIcon.kind === 'auto' || currentIcon.kind === 'icon') && currentIcon.tone
      ? currentIcon.tone
      : 'reasoning';
  const currentPreset: ProjectIconPreset | null =
    currentIcon?.kind === 'icon' ? currentIcon.icon : null;
  const isPinned = Boolean(projectSettings.pinned);
  const isArchived = Boolean(projectSettings.archived);
  const workspaceMode: ProjectWorkspaceMode = projectSettings.newThreadWorkspace ?? 'current';
  const groupingRule: ProjectGroupingRule = projectSettings.groupingRule ?? 'default';

  const effortOptions = effectiveModelDisplay.supportedEfforts.length > 0
    ? effectiveModelDisplay.supportedEfforts
    : ['', 'low', 'medium', 'high', 'xhigh'];
  const currentEffortText = effortLabel(effectiveModelDisplay.effort, true);

  return (
    <div ref={pageRef} className="settings-page projects-settings-page">
      {/* Centered scope bar */}
      <div className="projects-scope-bar" role="region" aria-label="Project settings scope">
        <span className="projects-scope-label">Applying settings for</span>
        <div className="projects-popover-anchor">
          <button
            type="button"
            className="projects-scope-trigger"
            aria-label="Select project"
            aria-haspopup="listbox"
            aria-expanded={openPopover === 'project'}
            disabled={projects.length === 0}
            onClick={() => setOpenPopover(curr => (curr === 'project' ? null : 'project'))}
          >
            {selectedProject ? (
              <ProjectIconBadge
                projectId={selectedProject.id}
                name={selectedProject.name}
                config={currentIcon}
                size="sm"
              />
            ) : null}
            <span className="projects-scope-trigger-label">
              {selectedProject ? selectedProject.name : 'No projects'}
            </span>
            <ChevronDown size={14} className="projects-scope-chevron" aria-hidden="true" />
          </button>

          {openPopover === 'project' && (
            <div className="projects-popover" role="listbox" aria-label="Projects">
              {projects.map(project => {
                const entrySettings = settingsMap[project.id];
                const isSelected = project.id === selectedProject?.id;
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                    onClick={() => {
                      setSelectedProjectId(project.id);
                      setOpenPopover(null);
                    }}
                  >
                    <ProjectIconBadge
                      projectId={project.id}
                      name={project.name}
                      config={entrySettings?.icon}
                      size="sm"
                    />
                    <span className="projects-popover-item-copy">
                      <span className="projects-popover-item-title">{project.name}</span>
                    </span>
                    {entrySettings?.archived && (
                      <span className="projects-popover-badge">Archived</span>
                    )}
                    {isSelected && (
                      <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
              {nativeAvailable && (
                <>
                  <div className="projects-popover-divider" role="separator" />
                  <button
                    type="button"
                    className="projects-popover-item"
                    disabled={addingProject}
                    onClick={() => void handleAddProjectFolder()}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    <span className="projects-popover-item-title">
                      {addingProject ? 'Adding…' : 'Add project folder'}
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <span className="projects-scope-label">across</span>

        <div className="projects-popover-anchor">
          <button
            type="button"
            className="projects-scope-trigger is-env"
            aria-label="Select environment"
            aria-haspopup="listbox"
            aria-expanded={openPopover === 'env'}
            onClick={() => setOpenPopover(curr => (curr === 'env' ? null : 'env'))}
          >
            <span className="projects-scope-trigger-label">
              {envScope === 'all' ? 'All environments' : 'Local'}
            </span>
            <ChevronDown size={14} className="projects-scope-chevron" aria-hidden="true" />
          </button>

          {openPopover === 'env' && (
            <div className="projects-popover projects-popover-right" role="listbox" aria-label="Environments">
              {([
                { id: 'all', label: 'All environments' },
                { id: 'local', label: 'Local' },
              ] as const).map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={envScope === item.id}
                  className={`projects-popover-item${envScope === item.id ? ' is-selected' : ''}`}
                  onClick={() => {
                    setEnvScope(item.id);
                    setOpenPopover(null);
                  }}
                >
                  <span className="projects-popover-item-copy">
                    <span className="projects-popover-item-title">{item.label}</span>
                  </span>
                  {envScope === item.id && (
                    <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Info Callout Banner */}
      <div className="projects-info-banner" role="note">
        <Info size={16} className="projects-info-icon" aria-hidden="true" />
        <span>
          Can&apos;t find a setting? Keep this project picked above and hop to any other settings page.
        </span>
      </div>

      {!selectedProject ? (
        <div className="projects-card">
          <div className="projects-empty-card">
            <p>No projects added yet. Add a project folder to configure its name, icon, defaults, and actions.</p>
            <button
              type="button"
              className="projects-btn"
              disabled={!nativeAvailable || addingProject}
              onClick={() => void handleAddProjectFolder()}
            >
              <FolderPlus size={14} aria-hidden="true" />
              <span>{addingProject ? 'Choosing…' : 'Add project folder'}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Identity & Visibility Card */}
          <div className="projects-card">
            <div className="projects-row">
              <div className="projects-row-copy">
                <label htmlFor="projects-name-input" className="projects-row-title">
                  Name
                </label>
                <p className="projects-row-desc">
                  The shared name for this project group in the sidebar and thread lists.
                </p>
              </div>
              <div className="projects-row-controls">
                <input
                  id="projects-name-input"
                  type="text"
                  className="projects-name-input"
                  value={nameDraft}
                  disabled={savingName}
                  maxLength={120}
                  onChange={e => setNameDraft(e.target.value)}
                  onBlur={() => void commitProjectName()}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitProjectName();
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setNameDraft(selectedProject.name);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>
            </div>

            <div className="projects-row">
              <div className="projects-row-copy">
                <span className="projects-row-title">Project icon</span>
                <p className="projects-row-desc">{describeProjectIcon(currentIcon)}</p>
              </div>
              <div className="projects-row-controls">
                <ProjectIconBadge
                  projectId={selectedProject.id}
                  name={nameDraft || selectedProject.name}
                  config={currentIcon}
                  size="md"
                />
                <div className="projects-popover-anchor">
                  <button
                    type="button"
                    className="projects-btn"
                    aria-expanded={openPopover === 'icon'}
                    aria-haspopup="dialog"
                    onClick={() => setOpenPopover(curr => (curr === 'icon' ? null : 'icon'))}
                  >
                    Choose icon
                  </button>
                  {openPopover === 'icon' && (
                    <div
                      className="projects-popover projects-popover-right projects-icon-popover"
                      role="dialog"
                      aria-label="Choose project icon"
                    >
                      <p className="projects-icon-popover-label">Icon</p>
                      <div className="projects-icon-grid">
                        {PROJECT_ICON_PRESETS.map(preset => (
                          <button
                            key={preset.id}
                            type="button"
                            className={`projects-icon-choice${currentPreset === preset.id ? ' is-selected' : ''}`}
                            aria-label={preset.label}
                            title={preset.label}
                            onClick={() => updateIcon({ kind: 'icon', icon: preset.id, tone: currentTone })}
                          >
                            <ProjectPresetGlyph icon={preset.id} size={16} />
                          </button>
                        ))}
                      </div>
                      <p className="projects-icon-popover-label">Color</p>
                      <div className="projects-tone-row">
                        {PROJECT_ICON_TONES.map(tone => (
                          <button
                            key={tone.id}
                            type="button"
                            data-tone={tone.id}
                            className={`projects-tone-swatch${currentTone === tone.id ? ' is-selected' : ''}`}
                            aria-label={tone.label}
                            title={tone.label}
                            onClick={() =>
                              updateIcon(
                                currentPreset
                                  ? { kind: 'icon', icon: currentPreset, tone: tone.id }
                                  : { kind: 'auto', tone: tone.id },
                              )
                            }
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        className="projects-btn projects-icon-reset"
                        onClick={() => {
                          updateIcon({ kind: 'auto' });
                          setOpenPopover(null);
                        }}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Reset to automatic</span>
                      </button>
                    </div>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="projects-file-input"
                  aria-label="Project icon image file"
                  onChange={e => void handleIconFileChange(e)}
                />
                <button
                  type="button"
                  className="projects-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose file
                </button>
              </div>
            </div>

            <div className="projects-row">
              <div className="projects-row-copy">
                <label htmlFor="projects-pin-switch" className="projects-row-title">
                  Pin
                </label>
                <p className="projects-row-desc">Pinned projects come first in project pickers.</p>
              </div>
              <div className="projects-row-controls">
                <input
                  id="projects-pin-switch"
                  type="checkbox"
                  role="switch"
                  className="switch projects-switch"
                  aria-label="Pin project"
                  checked={isPinned}
                  onChange={e => handleTogglePin(e.target.checked)}
                />
              </div>
            </div>

            <div className="projects-row">
              <div className="projects-row-copy">
                <span className="projects-row-title">{isArchived ? 'Archived' : 'Archive'}</span>
                <p className="projects-row-desc">
                  {isArchived
                    ? 'Hidden from project pickers. Threads and files are kept.'
                    : 'Hides the project from project pickers. Threads and files are kept.'}
                </p>
              </div>
              <div className="projects-row-controls">
                <button
                  type="button"
                  className="projects-btn"
                  onClick={handleToggleArchive}
                >
                  {isArchived ? 'Unarchive' : 'Archive'}
                </button>
              </div>
            </div>
          </div>

          {/* New threads */}
          <section className="projects-section" aria-labelledby="projects-new-threads-heading">
            <h2 id="projects-new-threads-heading" className="projects-section-heading">
              New threads
            </h2>
            <div className="projects-card">
              <div className="projects-row">
                <div className="projects-row-copy">
                  <span className="projects-row-title">
                    Model
                    <Layers size={13} className="projects-row-title-icon" aria-hidden="true" />
                  </span>
                  <p className="projects-row-desc">Model for new threads in this project.</p>
                </div>
                <div className="projects-row-controls">
                  <div className="projects-popover-anchor">
                    <button
                      type="button"
                      className="projects-btn projects-btn-model"
                      aria-label="Model for new threads"
                      aria-haspopup="listbox"
                      aria-expanded={openPopover === 'model'}
                      onClick={() => setOpenPopover(curr => (curr === 'model' ? null : 'model'))}
                    >
                      <span className="projects-btn-model-icon" aria-hidden="true">
                        <ProviderIcon
                          driver={effectiveModelDisplay.driver}
                          size={16}
                          badge={effectiveModelDisplay.badge}
                        />
                      </span>
                      <span>{effectiveModelDisplay.label}</span>
                    </button>

                    {openPopover === 'model' && (
                      <div
                        className="projects-popover projects-popover-right"
                        role="listbox"
                        aria-label="Choose model for new threads"
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={!effectiveModelDisplay.isOverride}
                          className={`projects-popover-item${!effectiveModelDisplay.isOverride ? ' is-selected' : ''}`}
                          onClick={() => handleSelectProjectModel(null)}
                        >
                          <span className="projects-popover-item-copy">
                            <span className="projects-popover-item-title">Use global default</span>
                            <span className="projects-popover-item-sub">
                              {globalDefaultSummary.providerLabel} · {globalDefaultSummary.modelLabel}
                            </span>
                          </span>
                          {!effectiveModelDisplay.isOverride && (
                            <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                          )}
                        </button>

                        {connectedInstances.map(account => (
                          <div key={account.instance.id}>
                            <div className="projects-popover-divider" role="separator" />
                            <div className="projects-popover-group-label">{account.name}</div>
                            {(account.models.length > 0
                              ? account.models
                              : [{ id: '', name: 'Provider default', defaultEffort: '', supportedEfforts: [] }]
                            ).map(model => {
                              const isSelected =
                                projectSettings.newThreadModel?.instanceId === account.instance.id &&
                                (projectSettings.newThreadModel?.modelId ?? '') === model.id;
                              return (
                                <button
                                  key={`${account.instance.id}:${model.id}`}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                                  onClick={() =>
                                    handleSelectProjectModel({
                                      instanceId: account.instance.id,
                                      modelId: model.id,
                                      providerId: null,
                                      label: model.name,
                                      driver: account.driver,
                                      effort: model.defaultEffort || account.instance.reasoningEffort || '',
                                    })
                                  }
                                >
                                  <ProviderIcon
                                    driver={account.driver}
                                    size={15}
                                    badge={accountBadges.get(account.instance.id) ?? null}
                                  />
                                  <span className="projects-popover-item-copy">
                                    <span className="projects-popover-item-title">
                                      {formatCompactModelName(model.name)}
                                    </span>
                                  </span>
                                  {isSelected && (
                                    <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ))}

                        {builtInModelOptions.length > 0 && (
                          <div>
                            <div className="projects-popover-divider" role="separator" />
                            <div className="projects-popover-group-label">LM Code</div>
                            {builtInModelOptions.map(opt => {
                              const provider = opt.selection.providerId
                                ? providers?.find(p => p.id === opt.selection.providerId)
                                : undefined;
                              const isSelected =
                                projectSettings.newThreadModel?.instanceId === 'lmcode' &&
                                (projectSettings.newThreadModel?.providerId ?? null) === (opt.selection.providerId ?? null) &&
                                (projectSettings.newThreadModel?.modelId ?? '') === opt.selection.modelId;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                                  onClick={() =>
                                    handleSelectProjectModel({
                                      instanceId: 'lmcode',
                                      providerId: opt.selection.providerId,
                                      modelId: opt.selection.modelId,
                                      label: opt.label,
                                      driver: opt.selection.providerId ? resolveApiProviderBrand(provider) : 'lmcode',
                                    })
                                  }
                                >
                                  <ProviderIcon
                                    driver={opt.selection.providerId ? resolveApiProviderBrand(provider) : 'lmcode'}
                                    size={15}
                                  />
                                  <span className="projects-popover-item-copy">
                                    <span className="projects-popover-item-title">{opt.label}</span>
                                  </span>
                                  {isSelected && (
                                    <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="projects-popover-anchor">
                    <button
                      type="button"
                      className="projects-btn projects-btn-effort"
                      aria-label="Reasoning effort for new threads"
                      aria-haspopup="listbox"
                      aria-expanded={openPopover === 'effort'}
                      onClick={() => setOpenPopover(curr => (curr === 'effort' ? null : 'effort'))}
                    >
                      <Gauge size={14} aria-hidden="true" />
                      <span>{currentEffortText}</span>
                    </button>

                    {openPopover === 'effort' && (
                      <div
                        className="projects-popover projects-popover-right"
                        role="listbox"
                        aria-label="Choose reasoning effort"
                      >
                        {effortOptions.map(level => {
                          const isSelected = (effectiveModelDisplay.effort || '') === level;
                          return (
                            <button
                              key={level || 'default'}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                              onClick={() => handleSelectEffort(level)}
                            >
                              <span className="projects-popover-item-copy">
                                <span className="projects-popover-item-title">
                                  {effortLabel(level, false)}
                                </span>
                              </span>
                              {isSelected && (
                                <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="projects-row">
                <div className="projects-row-copy">
                  <label htmlFor="projects-workspace-select" className="projects-row-title">
                    Workspace
                    <Layers size={13} className="projects-row-title-icon" aria-hidden="true" />
                  </label>
                  <p className="projects-row-desc">Where new threads in this project start.</p>
                </div>
                <div className="projects-row-controls">
                  <select
                    id="projects-workspace-select"
                    className="projects-select"
                    value={workspaceMode}
                    onChange={e => handleWorkspaceModeChange(e.target.value as ProjectWorkspaceMode)}
                  >
                    <option value="current">Current checkout</option>
                    <option value="worktree">New worktree</option>
                    <option value="ask">Ask every time</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          {/* Actions */}
          <section className="projects-section" aria-labelledby="projects-actions-heading">
            <h2 id="projects-actions-heading" className="projects-section-heading">
              Actions
            </h2>
            <div className="projects-card">
              <div className="projects-row">
                <div className="projects-row-copy">
                  <span className="projects-row-title">
                    Actions
                    <Layers size={13} className="projects-row-title-icon" aria-hidden="true" />
                  </span>
                  <p className="projects-row-desc">
                    Commands that run in this project&apos;s checkout or its worktree, with optional shortcuts.
                  </p>
                </div>
                <div className="projects-row-controls">
                  <button
                    type="button"
                    className="projects-btn"
                    onClick={openNewActionForm}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Add action</span>
                  </button>
                </div>
              </div>

              {actionEditorOpen && (
                <form className="projects-action-form" onSubmit={handleSaveAction}>
                  <div className="projects-action-form-grid">
                    <input
                      type="text"
                      className="projects-action-input"
                      aria-label="Action name"
                      placeholder="Name (e.g. Dev server)"
                      value={actionName}
                      onChange={e => setActionName(e.target.value)}
                      required
                    />
                    <input
                      type="text"
                      className="projects-action-input"
                      aria-label="Action command"
                      placeholder="Command (e.g. npm run dev)"
                      value={actionCommand}
                      onChange={e => setActionCommand(e.target.value)}
                      required
                    />
                    <input
                      type="text"
                      className="projects-action-input"
                      aria-label="Action shortcut"
                      placeholder="Shortcut (optional)"
                      value={actionShortcut}
                      onChange={e => setActionShortcut(e.target.value)}
                    />
                  </div>
                  <div className="projects-action-form-buttons">
                    <button
                      type="button"
                      className="projects-btn"
                      onClick={() => {
                        setActionEditorOpen(false);
                        setEditingActionId(null);
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="projects-btn projects-btn-primary"
                      disabled={!actionName.trim() || !actionCommand.trim()}
                    >
                      {editingActionId ? 'Save action' : 'Add action'}
                    </button>
                  </div>
                </form>
              )}

              {actions.length === 0 && !actionEditorOpen ? (
                <div className="projects-empty-row">No actions configured.</div>
              ) : (
                actions.map(item => (
                  <div className="projects-row projects-row-compact" key={item.id}>
                    <div className="projects-row-copy">
                      <span className="projects-row-title">{item.name}</span>
                      <code className="projects-action-command">{item.command}</code>
                    </div>
                    <div className="projects-row-controls">
                      {item.shortcut && <kbd className="projects-action-shortcut">{item.shortcut}</kbd>}
                      <button
                        type="button"
                        className="projects-icon-btn"
                        aria-label={`Edit ${item.name}`}
                        title="Edit action"
                        onClick={() => openEditActionForm(item)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="projects-icon-btn is-danger"
                        aria-label={`Remove ${item.name}`}
                        title="Remove action"
                        onClick={() => handleDeleteAction(item.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Checkouts */}
          <section className="projects-section" aria-labelledby="projects-checkouts-heading">
            <h2 id="projects-checkouts-heading" className="projects-section-heading">
              Checkouts
            </h2>
            <div className="projects-card">
              <div className="projects-card-note">
                Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move a checkout to a different project.
              </div>
              <div className="projects-row">
                <div className="projects-row-copy">
                  <span className="projects-row-title">{checkoutHostLabel()}</span>
                  <p className="projects-row-desc">{selectedProject.path}</p>
                </div>
                <div className="projects-row-controls">
                  <select
                    aria-label={`Grouping rule for ${selectedProject.name}`}
                    className="projects-select"
                    value={groupingRule}
                    onChange={e => handleGroupingRuleChange(e.target.value as ProjectGroupingRule)}
                  >
                    <option value="default">Default (Group by repository)</option>
                    <option value="separate">Keep separate (By folder)</option>
                    <option value="parent">Group by parent directory</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          {/* Danger */}
          <section className="projects-section" aria-labelledby="projects-danger-heading">
            <h2 id="projects-danger-heading" className="projects-section-heading">
              Danger
            </h2>
            <div className="projects-card">
              <div className="projects-row">
                <div className="projects-row-copy">
                  <span className="projects-row-title">Remove project</span>
                  <p className="projects-row-desc">
                    Deletes the project entry and its threads. Files on disk are not touched.
                  </p>
                </div>
                <div className="projects-row-controls">
                  <button
                    type="button"
                    className="projects-btn projects-btn-danger"
                    disabled={removing}
                    onClick={() => void handleRemoveProject()}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>{removing ? 'Removing…' : 'Remove project'}</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {error && (
        <p className="projects-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
