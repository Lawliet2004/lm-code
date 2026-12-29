import { useScheduler } from '../hooks/useScheduler';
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
  MessageSquare,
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
  onOpenRun?: (id:string)=>void;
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
  onOpenRun,
  onStartInChat,
}: ScheduledTasksSettingsProps) {
  const scheduler = useScheduler(nativeAvailable);
  const settingsMap = useProjectSettings();
  const [tasks, updateTasks, saveError] = useScheduledTasks();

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
      if (!updateTasks(prev =>
        prev.map(task =>
          task.id === existingId
            ? {
                ...task,
                ...draft,
                updatedAt: now,
              }
            : task,
        ),
      )) return;
    } else {
      const next: ScheduledTask = {
        id: createTaskId(),
        ...draft,
        enabled: true,
        createdAt: now,
        updatedAt: now,
        lastRunAt: null,
      };
      if (!updateTasks(prev => [next, ...prev])) return;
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

        <p className="st-status-note">
          <Info size={13} aria-hidden="true" />
          <span>Activate a task to run while LM Code is open. Missed times run once on return. Pause before editing. Draft only inserts the prompt in the current thread.</span>
        </p>
        {Object.entries(scheduler.jobs).filter(([id]) => !tasks.some(t => t.id === id)).map(([id, job]) => {
          const run = scheduler.runs.find(r => r.taskId === id && ['queued','running','stopping','waiting'].includes(r.status));
          return <p role="alert" key={id}>Active schedule without a local draft · {job.name}
            <button type="button" className="secondary" onClick={() => void scheduler.change(run ? 'cancel' : 'pause', run?.id ?? id)}>
              {run ? 'Cancel run' : 'Pause schedule'}
            </button>
          </p>;
        })}
        {scheduler.error && <p role="alert">{scheduler.error}</p>}
        {saveError && !modalState.open && <p role="alert">{saveError}</p>}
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
              {visibleTasks.map(saved => {
                const job = scheduler.jobs[saved.id];
                const task = scheduler.desktop ? {...saved,enabled:!!job} : saved;
                const runs = scheduler.runs.filter(r=>r.taskId===task.id);
                const current = runs.find(r => ['queued', 'running', 'stopping', 'waiting'].includes(r.status));
                const taskProject = task.projectId
                  ? projects.find(p => p.id === task.projectId) ?? null
                  : null;
                const badge =
                  task.model && task.model.instanceId !== 'lmcode'
                    ? accountBadges.get(task.model.instanceId)
                    : undefined;
                const model = saved.model;
                const provider = model?.instanceId === 'lmcode'
                  ? providers?.find(p => p.id === model.providerId)?.name || model.providerId || 'LM Code'
                  : providerHub?.snapshot?.config.instances.find(i => i.id === model?.instanceId)?.displayName || model?.instanceId;
                const target = model
                  ? `${provider} · ${model.modelId || 'Provider default'}`
                  : 'No model selected';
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
                          <span>{formatScheduleBadge(task.schedule)}{!task.enabled && <span> · <span>Paused</span></span>}</span>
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
                            <span className="st-meta-item-text" title={target}>{task.model.label}</span>
                          </span>
                        )}
                      </div>
                      {job?.next && <small>Next run {new Date(job.next).toLocaleString()}</small>}
                      {job && task.schedule.kind === 'webhook' && !job.endpoint && <small>Waiting for local webhook listener…</small>}
                      {job?.endpoint && <details>
                        <summary>Local webhook</summary>
                        <p>POST with a unique Idempotency-Key header. Keep this URL private. The request body is ignored.</p>
                        <input className="st-input st-webhook-input" aria-label="Active webhook URL" readOnly value={job.endpoint} onFocus={e=>e.target.select()} />
                      </details>}
                      {current?.status === 'waiting' && current.step != null && job?.steps?.[current.step] && <div>
                        <strong>Step {current.step + 2} needs approval</strong>
                        <p className="st-task-prompt">{job.steps[current.step]}</p>
                        <button className="secondary" type="button" onClick={async () => {
                          const step = current.step!;
                          if (await confirm(job.steps![step], { title: 'Send next prompt to the same thread?' }))
                            await scheduler.change('approveStep', current.id, { step });
                        }}>Review and continue</button>
                      </div>}
                      {runs.length>0 && <details>
                        <summary>Last run · {runs[0].status} · {new Date(runs[0].at).toLocaleString()}</summary>
                        {runs.map(r=><p key={r.id}>{new Date(r.at).toLocaleString()} · {r.status} {r.error}
                          {r.conversationId && onOpenRun && <button className="secondary" onClick={()=>onOpenRun(r.conversationId!)}>Open thread</button>}
                        </p>)}
                      </details>}
                    </div>

                    <div className="st-task-actions">
                      {current ? <button className="st-run-btn" disabled={current.status==='stopping'} onClick={()=>void scheduler.change('cancel',current.id)}>Cancel</button>
                        : job && <button className="st-run-btn" onClick={()=>void scheduler.change('run',task.id)}>Run now</button>}
                      {onStartInChat && (
                        <button
                          type="button"
                          className="st-run-btn"
                          aria-label={`Draft ${task.name} in chat`}
                          disabled={!task.prompt.trim()}
                          onClick={() => onStartInChat(task.prompt.trim())}
                        >
                          <MessageSquare size={11} aria-hidden="true" />
                          <span>Draft</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="st-icon-btn"
                        disabled={!!job || !!current || (scheduler.desktop && !scheduler.ready)} aria-label={`Edit ${task.name}`}
                        title="Edit task"
                        onClick={() => setModalState({ open: true, task })}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="st-icon-btn is-danger"
                        disabled={!!job || !!current || (scheduler.desktop && !scheduler.ready)} aria-label={`Delete ${task.name}`}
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
                        disabled={scheduler.desktop && (!scheduler.ready || !!current || (!job && !model))}
                        onChange={async event => {
                          if (!scheduler.desktop) return handleToggleTask(task.id,event.target.checked);
                          if (job) return void scheduler.change('pause',task.id);
                          try {
                            if (await confirm(`Activate "${task.name}" for ${taskProject?.name ?? 'this project'} with ${target}? Scheduled prompts are sent automatically. LM Code uses Ask access. Connected agents enforce their own permissions. Worktrees remain on disk.`,{title:'Activate scheduled task'}))
                              await scheduler.change('activate',task.id,saved);
                          } catch { /* A dismissed native prompt grants no authority. */ }
                        }}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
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
          saveError={saveError}
          onSave={handleSaveTask}
          onClose={() => setModalState({ open: false, task: null })}
        />
      )}
    </div>
  );
}
