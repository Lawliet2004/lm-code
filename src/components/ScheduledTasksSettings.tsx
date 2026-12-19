import { useEffect, useMemo, useRef, useState } from 'react';
import { confirm } from '@tauri-apps/plugin-dialog';
import {
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Folder,
  GitBranch,
  Info,
  Monitor,
  Pencil,
  Play,
  Plus,
  Trash2,
  Webhook,
} from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { nativeAvailable as defaultNativeAvailable } from '../lib/api';
import { useProjectSettings } from '../lib/projectSettings';
import { computeAccountBadges } from '../lib/providerHub';
import {
  DEFAULT_ENVIRONMENTS,
  createTaskId,
  formatBaseBranchLabel,
  formatNextRunLabel,
  formatRelativeRunTime,
  formatScheduleBadge,
  matchesTaskScope,
  useScheduledTasks,
  type ScheduledTask,
} from '../lib/scheduledTasks';
import type { ModelSelection, Project, ProviderConnection } from '../lib/types';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { ProjectIconBadge } from './ProjectIconBadge';
import { ScheduledTaskModal, type ScheduledTaskDraft } from './ScheduledTaskModal';
import './ProjectsSettings.css';
import './ScheduledTasksSettings.css';

type ScopeMenu = 'project' | 'env' | null;

export interface ScheduledTasksSettingsProps {
  projects: Project[];
  activeProjectId: string | null;
  activeProjectPath?: string;
  nativeAvailable?: boolean;
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
  onStartInChat?: (prompt: string) => void;
}

export function ScheduledTasksSettings({
  projects,
  activeProjectId,
  activeProjectPath,
  nativeAvailable = defaultNativeAvailable,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
  onStartInChat,
}: ScheduledTasksSettingsProps) {
  const settingsMap = useProjectSettings();
  const [tasks, updateTasks] = useScheduledTasks();

  const initialProjectScope = useMemo(() => {
    if (activeProjectId && projects.some(p => p.id === activeProjectId)) return activeProjectId;
    if (activeProjectPath) {
      const match = projects.find(p => p.path === activeProjectPath);
      if (match) return match.id;
    }
    return projects[0]?.id ?? null;
  }, [activeProjectId, activeProjectPath, projects]);

  const [projectScopeId, setProjectScopeId] = useState<string | null>(initialProjectScope);
  const [envScopeId, setEnvScopeId] = useState<string>('all');
  const [openMenu, setOpenMenu] = useState<ScopeMenu>(null);
  const [modalState, setModalState] = useState<{ open: boolean; task: ScheduledTask | null }>({
    open: false,
    task: null,
  });

  const scopeRef = useRef<HTMLDivElement>(null);

  // Keep selected project valid when workspace project list changes.
  useEffect(() => {
    if (projectScopeId !== null && !projects.some(p => p.id === projectScopeId)) {
      setProjectScopeId(projects[0]?.id ?? null);
    }
  }, [projectScopeId, projects]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (scopeRef.current && !scopeRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu]);

  const selectedProject = useMemo(
    () => (projectScopeId ? projects.find(p => p.id === projectScopeId) ?? null : null),
    [projectScopeId, projects],
  );

  const selectedEnvLabel =
    envScopeId === 'all'
      ? 'All environments'
      : DEFAULT_ENVIRONMENTS.find(e => e.id === envScopeId)?.label ?? 'All environments';

  const accountBadges = useMemo(
    () =>
      computeAccountBadges(
        (providerHub?.snapshot?.statuses ?? []).map(s => ({
          id: s.instanceId,
          driver: s.driver,
          name: s.displayName,
        })),
      ),
    [providerHub?.snapshot?.statuses],
  );

  const visibleTasks = useMemo(
    () => tasks.filter(task => matchesTaskScope(task, projectScopeId, envScopeId)),
    [tasks, projectScopeId, envScopeId],
  );

  function handleSaveTask(draft: ScheduledTaskDraft, existingId: string | null) {
    const now = Date.now();
    if (existingId) {
      updateTasks(prev =>
        prev.map(task =>
          task.id === existingId
            ? {
                ...task,
                ...draft,
                updatedAt: now,
              }
            : task,
        ),
      );
    } else {
      const next: ScheduledTask = {
        id: createTaskId(),
        ...draft,
        enabled: true,
        createdAt: now,
        updatedAt: now,
        lastRunAt: null,
      };
      updateTasks(prev => [next, ...prev]);
    }
    setModalState({ open: false, task: null });
  }

  function handleToggleTask(id: string, enabled: boolean) {
    const now = Date.now();
    updateTasks(prev =>
      prev.map(task => (task.id === id ? { ...task, enabled, updatedAt: now } : task)),
    );
  }

  async function handleDeleteTask(task: ScheduledTask) {
    if (nativeAvailable) {
      try {
        const approved = await confirm(
          `Delete scheduled task "${task.name}"?`,
          { title: 'Delete scheduled task', kind: 'warning' },
        );
        if (!approved) return;
      } catch {
        return;
      }
    }
    updateTasks(prev => prev.filter(item => item.id !== task.id));
  }

  function handleRunNow(task: ScheduledTask) {
    const now = Date.now();
    updateTasks(prev =>
      prev.map(item => (item.id === task.id ? { ...item, lastRunAt: now, updatedAt: now } : item)),
    );
    if (onStartInChat && task.prompt.trim()) {
      onStartInChat(task.prompt.trim());
    }
  }

  function renderScheduleIcon(kind: ScheduledTask['schedule']['kind']) {
    if (kind === 'webhook') return <Webhook size={11} aria-hidden="true" />;
    if (kind === 'once') return <Calendar size={11} aria-hidden="true" />;
    return <Clock size={11} aria-hidden="true" />;
  }

  return (
    <div className="settings-page scheduled-tasks-page">
      {/* Centered scope bar matching reference */}
      <div
        ref={scopeRef}
        className="st-scope-bar"
        role="region"
        aria-label="Scheduled tasks scope"
      >
        <span className="st-scope-label">Applying settings for</span>

        <div className="st-popover-anchor">
          <button
            type="button"
            className={`st-scope-trigger${selectedProject ? '' : ' is-plain'}`}
            aria-label="Filter by project"
            aria-haspopup="listbox"
            aria-expanded={openMenu === 'project'}
            onClick={() => setOpenMenu(curr => (curr === 'project' ? null : 'project'))}
          >
            {selectedProject && (
              <ProjectIconBadge
                projectId={selectedProject.id}
                name={selectedProject.name}
                config={settingsMap[selectedProject.id]?.icon}
                size="sm"
              />
            )}
            <span className="st-scope-trigger-label">
              {selectedProject ? selectedProject.name : 'All projects'}
            </span>
            <ChevronDown size={14} className="st-scope-chevron" aria-hidden="true" />
          </button>

          {openMenu === 'project' && (
            <div className="st-popover" role="listbox" aria-label="Projects">
              <button
                type="button"
                role="option"
                aria-selected={projectScopeId === null}
                className={`st-popover-item${projectScopeId === null ? ' is-selected' : ''}`}
                onClick={() => {
                  setProjectScopeId(null);
                  setOpenMenu(null);
                }}
              >
                <span className="st-popover-item-icon">
                  <Folder size={14} aria-hidden="true" />
                </span>
                <span className="st-popover-item-copy">
                  <span className="st-popover-item-title">All projects</span>
                </span>
                {projectScopeId === null && (
                  <Check size={14} className="st-popover-item-check" aria-hidden="true" />
                )}
              </button>
              {projects.length > 0 && <div className="st-popover-divider" role="separator" />}
              {projects.map(project => {
                const entrySettings = settingsMap[project.id];
                const isSelected = project.id === projectScopeId;
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                    onClick={() => {
                      setProjectScopeId(project.id);
                      setOpenMenu(null);
                    }}
                  >
                    <ProjectIconBadge
                      projectId={project.id}
                      name={project.name}
                      config={entrySettings?.icon}
                      size="sm"
                    />
                    <span className="st-popover-item-copy">
                      <span className="st-popover-item-title">{project.name}</span>
                    </span>
                    {isSelected && (
                      <Check size={14} className="st-popover-item-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span className="st-scope-label">across</span>

        <div className="st-popover-anchor">
          <button
            type="button"
            className="st-scope-trigger is-env"
            aria-label="Filter by environment"
            aria-haspopup="listbox"
            aria-expanded={openMenu === 'env'}
            onClick={() => setOpenMenu(curr => (curr === 'env' ? null : 'env'))}
          >
            <span className="st-scope-trigger-label">{selectedEnvLabel}</span>
            <ChevronDown size={14} className="st-scope-chevron" aria-hidden="true" />
          </button>

          {openMenu === 'env' && (
            <div className="st-popover is-right" role="listbox" aria-label="Environments">
              <button
                type="button"
                role="option"
                aria-selected={envScopeId === 'all'}
                className={`st-popover-item${envScopeId === 'all' ? ' is-selected' : ''}`}
                onClick={() => {
                  setEnvScopeId('all');
                  setOpenMenu(null);
                }}
              >
                <span className="st-popover-item-copy">
                  <span className="st-popover-item-title">All environments</span>
                </span>
                {envScopeId === 'all' && (
                  <Check size={14} className="st-popover-item-check" aria-hidden="true" />
                )}
              </button>
              <div className="st-popover-divider" role="separator" />
              {DEFAULT_ENVIRONMENTS.map(env => {
                const isSelected = envScopeId === env.id;
                return (
                  <button
                    key={env.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                    onClick={() => {
                      setEnvScopeId(env.id);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="st-popover-item-icon">
                      <Monitor size={14} aria-hidden="true" />
                    </span>
                    <span className="st-popover-item-copy">
                      <span className="st-popover-item-title">{env.label}</span>
                      <span className="st-popover-item-sub">{env.subtitle}</span>
                    </span>
                    {isSelected && (
                      <Check size={14} className="st-popover-item-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Main section */}
      <section className="st-section" aria-labelledby="scheduled-tasks-heading">
        <div className="st-section-head">
          <h2 id="scheduled-tasks-heading" className="st-section-title">
            Scheduled tasks
          </h2>
          <button
            type="button"
            className="st-new-task-btn"
            onClick={() => setModalState({ open: true, task: null })}
          >
            <Plus size={14} aria-hidden="true" />
            <span>New task</span>
          </button>
        </div>

        {visibleTasks.length === 0 ? (
          <div className="st-empty-card" role="status">
            <p className="st-empty-title">No scheduled tasks</p>
            <p className="st-empty-desc">
              No tasks match this environment and project selection.
            </p>
          </div>
        ) : (
          <>
            <div className="st-task-card" role="list" aria-label="Configured scheduled tasks">
              {visibleTasks.map(task => {
                const taskProject = task.projectId
                  ? projects.find(p => p.id === task.projectId) ?? null
                  : null;
                const badge =
                  task.model && task.model.instanceId !== 'lmcode'
                    ? accountBadges.get(task.model.instanceId)
                    : undefined;
                const lastRun = formatRelativeRunTime(task.lastRunAt);
                const chipClass = !task.enabled
                  ? ' is-paused'
                  : task.schedule.kind === 'webhook'
                    ? ' is-webhook'
                    : task.schedule.kind === 'once'
                      ? ' is-once'
                      : '';

                return (
                  <article
                    key={task.id}
                    role="listitem"
                    className={`st-task-row${task.enabled ? '' : ' is-paused'}`}
                  >
                    <div className="st-task-main">
                      <div className="st-task-title-row">
                        <h3 className="st-task-name">{task.name}</h3>
                        <span className={`st-schedule-chip${chipClass}`}>
                          {renderScheduleIcon(task.schedule.kind)}
                          <span>{task.enabled ? formatScheduleBadge(task.schedule) : 'Paused'}</span>
                        </span>
                      </div>
                      {task.prompt && <p className="st-task-prompt">{task.prompt}</p>}
                      <div className="st-task-meta">
                        {taskProject && (
                          <span className="st-meta-item">
                            <ProjectIconBadge
                              projectId={taskProject.id}
                              name={taskProject.name}
                              config={settingsMap[taskProject.id]?.icon}
                              size="xs"
                            />
                            <span className="st-meta-item-text">{taskProject.name}</span>
                          </span>
                        )}
                        <span className="st-meta-item">
                          {task.workspace === 'worktree' ? (
                            <>
                              <GitBranch size={12} aria-hidden="true" />
                              <span className="st-meta-item-text">
                                {task.baseBranch
                                  ? `Worktree · ${formatBaseBranchLabel(task.baseBranch)}`
                                  : 'New worktree'}
                              </span>
                            </>
                          ) : (
                            <>
                              <Folder size={12} aria-hidden="true" />
                              <span className="st-meta-item-text">Project directory</span>
                            </>
                          )}
                        </span>
                        {task.model && (
                          <span className="st-meta-item">
                            <ProviderIcon
                              driver={task.model.driver || task.model.instanceId}
                              size={13}
                              badge={badge}
                            />
                            <span className="st-meta-item-text">{task.model.label}</span>
                          </span>
                        )}
                        <span className="st-meta-item">
                          <span className="st-meta-item-text">
                            {lastRun
                              ? `Last run ${lastRun}`
                              : formatNextRunLabel(task.schedule, task.enabled)}
                          </span>
                        </span>
                      </div>
                    </div>

                    <div className="st-task-actions">
                      {onStartInChat && (
                        <button
                          type="button"
                          className="st-run-btn"
                          aria-label={`Run ${task.name} now`}
                          onClick={() => handleRunNow(task)}
                        >
                          <Play size={11} aria-hidden="true" />
                          <span>Run</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="st-icon-btn"
                        aria-label={`Edit ${task.name}`}
                        title="Edit task"
                        onClick={() => setModalState({ open: true, task })}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="st-icon-btn is-danger"
                        aria-label={`Delete ${task.name}`}
                        title="Delete task"
                        onClick={() => void handleDeleteTask(task)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                      <input
                        type="checkbox"
                        role="switch"
                        className="switch st-switch"
                        checked={task.enabled}
                        aria-label={`Enable ${task.name}`}
                        onChange={event => handleToggleTask(task.id, event.target.checked)}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
            <p className="st-status-note">
              <Info size={13} aria-hidden="true" />
              <span>
                Task definitions are saved locally. Background timer and webhook execution activate when the scheduler service is connected; use Run to launch a prompt directly in chat.
              </span>
            </p>
          </>
        )}
      </section>

      {modalState.open && (
        <ScheduledTaskModal
          task={modalState.task}
          defaultProjectId={projectScopeId}
          defaultEnvironmentId={envScopeId === 'all' ? 'local' : envScopeId}
          projects={projects}
          settingsMap={settingsMap}
          nativeAvailable={nativeAvailable}
          providerHub={providerHub}
          providers={providers}
          preferredModel={preferredModel}
          runtimeModelPath={runtimeModelPath}
          onSave={handleSaveTask}
          onClose={() => setModalState({ open: false, task: null })}
        />
      )}
    </div>
  );
}
