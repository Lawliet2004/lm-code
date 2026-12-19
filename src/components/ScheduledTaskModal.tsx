import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Folder,
  GitBranch,
  Monitor,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, nativeAvailable as defaultNativeAvailable } from '../lib/api';
import {
  computeAccountBadges,
  formatCompactModelName,
  formatDriverLabel,
  listBuiltInDefaultModelOptions,
  resolveApiProviderBrand,
  resolveDefaultProviderSummary,
} from '../lib/providerHub';
import type { ProjectSettingsMap } from '../lib/projectSettings';
import {
  DEFAULT_ENVIRONMENTS,
  LOCAL_ENVIRONMENT_ID,
  WEEKDAY_OPTIONS,
  createDefaultSchedule,
  formatBaseBranchLabel,
  formatNextRunLabel,
  generateWebhookToken,
  webhookEndpointPreview,
  type IntervalUnit,
  type ScheduleKind,
  type ScheduledTask,
  type ScheduledTaskDestination,
  type ScheduledTaskModel,
  type ScheduledTaskSchedule,
  type ScheduledTaskWorkspace,
} from '../lib/scheduledTasks';
import type { ModelSelection, Project, ProviderConnection } from '../lib/types';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { ProjectIconBadge } from './ProjectIconBadge';

type OpenFieldMenu = 'env' | 'destination' | 'project' | 'workspace' | 'branch' | 'model' | null;

interface ModelOption {
  key: string;
  model: ScheduledTaskModel;
  group: string;
  subtitle?: string;
}

interface BranchOption {
  value: string;
  label: string;
  subtitle?: string;
}

export interface ScheduledTaskDraft {
  name: string;
  prompt: string;
  environmentId: string;
  environmentLabel: string;
  destination: ScheduledTaskDestination;
  projectId: string | null;
  workspace: ScheduledTaskWorkspace;
  baseBranch: string;
  model: ScheduledTaskModel | null;
  schedule: ScheduledTaskSchedule;
}

export interface ScheduledTaskModalProps {
  task: ScheduledTask | null;
  defaultProjectId: string | null;
  defaultEnvironmentId: string;
  projects: Project[];
  settingsMap: ProjectSettingsMap;
  nativeAvailable?: boolean;
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
  onSave: (draft: ScheduledTaskDraft, existingId: string | null) => void;
  onClose: () => void;
}

function buildModelOptions({
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
}: {
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
}): { options: ModelOption[]; badges: Map<string, string> } {
  const snapshot = providerHub?.snapshot;
  const statuses = snapshot?.statuses ?? [];
  const badges = computeAccountBadges(
    statuses.map(s => ({ id: s.instanceId, driver: s.driver, name: s.displayName })),
  );
  const options: ModelOption[] = [];

  for (const status of statuses) {
    if (!status.enabled) continue;
    const visibleModels = (status.models ?? []).filter(m => !m.hidden);
    const groupLabel =
      status.displayName.trim() || formatDriverLabel(status.driver || status.instanceId);
    for (const model of visibleModels) {
      const compact = formatCompactModelName(model.name || model.id);
      options.push({
        key: `${status.instanceId}:${model.id}`,
        group: groupLabel,
        subtitle: model.description || undefined,
        model: {
          instanceId: status.instanceId,
          driver: status.driver,
          modelId: model.id,
          providerId: null,
          label: compact || model.name || model.id,
        },
      });
    }
  }

  const builtIns = listBuiltInDefaultModelOptions(providers ?? [], preferredModel, runtimeModelPath);
  for (const entry of builtIns) {
    const provider = entry.selection.providerId
      ? (providers ?? []).find(p => p.id === entry.selection.providerId)
      : undefined;
    const brand = provider ? resolveApiProviderBrand(provider) : 'lmcode';
    options.push({
      key: `lmcode:${entry.selection.providerId ?? 'local'}:${entry.selection.modelId || 'default'}`,
      group: provider ? provider.name : 'LM Code',
      subtitle: provider ? 'API provider' : 'Local runtime',
      model: {
        instanceId: 'lmcode',
        driver: brand,
        modelId: entry.selection.modelId,
        providerId: entry.selection.providerId,
        label: entry.selection.modelId
          ? formatCompactModelName(entry.selection.modelId)
          : entry.label,
      },
    });
  }

  return { options, badges };
}

function resolveDefaultModel({
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
}: {
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
}): ScheduledTaskModel {
  const snapshot = providerHub?.snapshot;
  const summary = resolveDefaultProviderSummary({
    config: snapshot?.config,
    statuses: snapshot?.statuses,
    providers,
    preferredModel,
    runtimeModelPath,
  });

  if (summary.isBuiltIn) {
    const provider = preferredModel?.providerId
      ? (providers ?? []).find(p => p.id === preferredModel.providerId)
      : undefined;
    const driver = provider ? resolveApiProviderBrand(provider) : 'lmcode';
    return {
      instanceId: 'lmcode',
      driver,
      modelId: summary.modelId || undefined,
      providerId: preferredModel?.providerId ?? null,
      label: formatCompactModelName(summary.modelLabel) || summary.modelLabel,
    };
  }

  const status = (snapshot?.statuses ?? []).find(s => s.instanceId === summary.instanceId);
  const instance = snapshot?.config.instances.find(i => i.id === summary.instanceId);
  return {
    instanceId: summary.instanceId,
    driver: status?.driver ?? instance?.driver ?? summary.instanceId,
    modelId: summary.modelId || undefined,
    providerId: null,
    label: formatCompactModelName(summary.modelLabel) || summary.modelLabel,
  };
}

export function ScheduledTaskModal({
  task,
  defaultProjectId,
  defaultEnvironmentId,
  projects,
  settingsMap,
  nativeAvailable = defaultNativeAvailable,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
  onSave,
  onClose,
}: ScheduledTaskModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const modelSearchRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const subtitleId = useId();
  const nameInputId = useId();
  const promptInputId = useId();
  const intervalInputId = useId();
  const timeInputId = useId();
  const onceInputId = useId();
  const webhookInputId = useId();

  const initialEnv =
    DEFAULT_ENVIRONMENTS.find(e => e.id === (task?.environmentId ?? defaultEnvironmentId)) ??
    DEFAULT_ENVIRONMENTS[0];
  const initialProjectId =
    task !== null
      ? task.projectId
      : defaultProjectId && projects.some(p => p.id === defaultProjectId)
        ? defaultProjectId
        : projects[0]?.id ?? null;

  const { options: modelOptions, badges: accountBadges } = useMemo(
    () => buildModelOptions({ providerHub, providers, preferredModel, runtimeModelPath }),
    [providerHub, providers, preferredModel, runtimeModelPath],
  );
  const fallbackModel = useMemo(
    () => resolveDefaultModel({ providerHub, providers, preferredModel, runtimeModelPath }),
    [providerHub, providers, preferredModel, runtimeModelPath],
  );

  const [environmentId, setEnvironmentId] = useState(initialEnv.id);
  const [name, setName] = useState(task?.name ?? '');
  const [destination, setDestination] = useState<ScheduledTaskDestination>(
    task?.destination ?? 'new-thread',
  );
  const [projectId, setProjectId] = useState<string | null>(initialProjectId);
  const [workspace, setWorkspace] = useState<ScheduledTaskWorkspace>(
    task?.workspace ?? 'worktree',
  );
  const [baseBranch, setBaseBranch] = useState(task?.baseBranch ?? '');
  const [prompt, setPrompt] = useState(task?.prompt ?? '');
  const [selectedModel, setSelectedModel] = useState<ScheduledTaskModel>(
    task?.model ?? fallbackModel,
  );
  const [schedule, setSchedule] = useState<ScheduledTaskSchedule>(
    task?.schedule ?? createDefaultSchedule('interval'),
  );
  const [openMenu, setOpenMenu] = useState<OpenFieldMenu>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [error, setError] = useState('');

  const selectedProject = useMemo(
    () => (projectId ? projects.find(p => p.id === projectId) ?? null : null),
    [projectId, projects],
  );
  const selectedEnv =
    DEFAULT_ENVIRONMENTS.find(e => e.id === environmentId) ?? DEFAULT_ENVIRONMENTS[0];

  // Open native top-layer <dialog> so it always paints above SettingsModal.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
    const frame = requestAnimationFrame(() => nameInputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (el.open && typeof el.close === 'function') el.close();
      if (openerRef.current?.isConnected) openerRef.current.focus();
    };
  }, []);

  // Load real Git branches for the selected project when using a new worktree.
  useEffect(() => {
    let cancelled = false;
    if (!nativeAvailable || !selectedProject?.path || workspace !== 'worktree' || typeof api.workspaceGit !== 'function') {
      setBranches([]);
      setLoadingBranches(false);
      return;
    }
    setLoadingBranches(true);
    api.workspaceGit(undefined, selectedProject.path)
      .then(git => {
        if (cancelled) return;
        if (git.repository === false) {
          setBranches([]);
          return;
        }
        const options: BranchOption[] = [];
        const seen = new Set<string>();
        const pushOption = (value: string, subtitle?: string) => {
          const trimmed = value.trim();
          if (!trimmed || seen.has(trimmed)) return;
          seen.add(trimmed);
          options.push({ value: trimmed, label: formatBaseBranchLabel(trimmed), subtitle });
        };
        if (git.upstream) pushOption(git.upstream, 'Tracking branch');
        if (git.branch) pushOption(git.branch, 'Current local branch');
        for (const branch of git.branches ?? []) {
          pushOption(branch, branch.includes('/') ? 'Remote branch' : 'Local branch');
        }
        setBranches(options);
        setBaseBranch(prev => (prev && options.some(o => o.value === prev) ? prev : options[0]?.value ?? prev));
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingBranches(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nativeAvailable, selectedProject?.path, workspace]);

  // Close open inline dropdown when clicking outside its anchor.
  useEffect(() => {
    if (!openMenu) return;
    if (openMenu === 'model') {
      setModelQuery('');
      requestAnimationFrame(() => modelSearchRef.current?.focus());
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-st-menu-anchor]')) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openMenu]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return modelOptions;
    return modelOptions.filter(
      opt =>
        opt.model.label.toLowerCase().includes(q) ||
        opt.group.toLowerCase().includes(q) ||
        (opt.model.modelId ?? '').toLowerCase().includes(q),
    );
  }, [modelOptions, modelQuery]);

  const groupedModels = useMemo(() => {
    const groups = new Map<string, ModelOption[]>();
    for (const opt of filteredModels) {
      const existing = groups.get(opt.group);
      if (existing) existing.push(opt);
      else groups.set(opt.group, [opt]);
    }
    return Array.from(groups.entries());
  }, [filteredModels]);

  const branchChoices: BranchOption[] = useMemo(() => {
    if (branches.length > 0) return branches;
    const fallback: BranchOption[] = [
      { value: 'HEAD', label: 'Current branch (HEAD)', subtitle: 'Use active checkout tip' },
    ];
    if (baseBranch && baseBranch !== 'HEAD') {
      fallback.unshift({ value: baseBranch, label: formatBaseBranchLabel(baseBranch) });
    }
    return fallback;
  }, [branches, baseBranch]);

  const selectedBranchLabel = baseBranch
    ? formatBaseBranchLabel(baseBranch)
    : branches[0]?.label ?? (loadingBranches ? 'Loading branches…' : 'Current branch (HEAD)');

  const selectedModelBadge =
    selectedModel.instanceId !== 'lmcode' ? accountBadges.get(selectedModel.instanceId) : undefined;

  const destinationHint =
    destination === 'new-thread'
      ? 'Each run starts a new thread with the workspace and model below.'
      : 'Subsequent runs reuse a dedicated task thread with the workspace and model below.';

  function handleDismiss() {
    if (openMenu) {
      setOpenMenu(null);
      return;
    }
    onClose();
  }

  function handleScheduleKindChange(kind: ScheduleKind) {
    setError('');
    setSchedule(prev => {
      if (prev.kind === kind) return prev;
      return createDefaultSchedule(kind, prev.kind === 'webhook' ? prev.token : undefined);
    });
  }

  function toggleWeekday(dayValue: number) {
    setSchedule(prev => {
      if (prev.kind !== 'fixed') return prev;
      const exists = prev.days.includes(dayValue);
      const nextDays = exists ? prev.days.filter(d => d !== dayValue) : [...prev.days, dayValue];
      return { ...prev, days: nextDays };
    });
  }

  async function copyWebhookUrl(token: string) {
    const url = webhookEndpointPreview(token);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    if (!trimmedName) {
      setError('Enter a name for this task.');
      nameInputRef.current?.focus();
      return;
    }
    if (!trimmedPrompt) {
      setError('Describe what the agent should do when this task runs.');
      return;
    }
    if (schedule.kind === 'interval' && (!Number.isFinite(schedule.every) || schedule.every < 1)) {
      setError('Choose an interval of at least 1.');
      return;
    }
    if (schedule.kind === 'fixed' && !/^\d{2}:\d{2}$/.test(schedule.time)) {
      setError('Choose a valid time of day.');
      return;
    }
    if (schedule.kind === 'once') {
      const parsed = new Date(schedule.runAt);
      if (!Number.isFinite(parsed.getTime())) {
        setError('Choose a valid date and time for this one-time task.');
        return;
      }
    }

    setError('');
    onSave(
      {
        name: trimmedName,
        prompt: trimmedPrompt,
        environmentId: selectedEnv.id,
        environmentLabel: selectedEnv.label,
        destination,
        projectId,
        workspace,
        baseBranch: workspace === 'worktree' ? (baseBranch || branches[0]?.value || 'HEAD') : '',
        model: selectedModel,
        schedule,
      },
      task?.id ?? null,
    );
  }

  return (
    <dialog
      ref={dialogRef}
      className="st-modal-dialog"
      aria-labelledby={titleId}
      aria-describedby={subtitleId}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        handleDismiss();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          handleDismiss();
        }
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form className="st-modal-form" onSubmit={handleSubmit} noValidate>
        <header className="st-modal-header">
          <h2 id={titleId} className="st-modal-title">
            {task ? 'Edit task' : 'New task'}
          </h2>
          <p id={subtitleId} className="st-modal-subtitle">
            Run a prompt automatically on an interval, at a fixed time, once at a set date, or when a webhook is called.
          </p>
          <button
            type="button"
            className="st-modal-close"
            aria-label="Close task dialog"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="st-modal-body">
          {/* Runs on */}
          <div className="st-field">
            <span className="st-field-label" id={`${titleId}-runs-on`}>Runs on</span>
            <div className="st-popover-anchor" data-st-menu-anchor>
              <button
                type="button"
                className="st-select-trigger"
                aria-labelledby={`${titleId}-runs-on`}
                aria-haspopup="listbox"
                aria-expanded={openMenu === 'env'}
                onClick={() => setOpenMenu(curr => (curr === 'env' ? null : 'env'))}
              >
                <span className="st-select-trigger-value">
                  <span className="st-select-trigger-icon">
                    <Monitor size={15} aria-hidden="true" />
                  </span>
                  <span className="st-select-trigger-text">{selectedEnv.label}</span>
                </span>
                <ChevronDown size={15} className="st-scope-chevron" aria-hidden="true" />
              </button>
              {openMenu === 'env' && (
                <div className="st-popover is-full" role="listbox" aria-label="Execution environment">
                  {DEFAULT_ENVIRONMENTS.map(env => {
                    const isSelected = env.id === environmentId;
                    return (
                      <button
                        key={env.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                        onClick={() => {
                          setEnvironmentId(env.id || LOCAL_ENVIRONMENT_ID);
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
                        {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Name */}
          <div className="st-field">
            <label htmlFor={nameInputId} className="st-field-label">Name</label>
            <input
              ref={nameInputRef}
              id={nameInputId}
              type="text"
              className="st-input"
              placeholder="e.g. Check for Sentry issues"
              value={name}
              onChange={event => {
                setName(event.target.value);
                if (error) setError('');
              }}
            />
          </div>

          {/* Destination */}
          <div className="st-field">
            <span className="st-field-label" id={`${titleId}-destination`}>Destination</span>
            <div className="st-popover-anchor" data-st-menu-anchor>
              <button
                type="button"
                className="st-select-trigger"
                aria-labelledby={`${titleId}-destination`}
                aria-haspopup="listbox"
                aria-expanded={openMenu === 'destination'}
                onClick={() => setOpenMenu(curr => (curr === 'destination' ? null : 'destination'))}
              >
                <span className="st-select-trigger-value">
                  <span className="st-select-trigger-text">
                    {destination === 'new-thread' ? 'New thread each run' : 'Reuse dedicated thread'}
                  </span>
                </span>
                <ChevronDown size={15} className="st-scope-chevron" aria-hidden="true" />
              </button>
              {openMenu === 'destination' && (
                <div className="st-popover is-full" role="listbox" aria-label="Task destination">
                  {[
                    {
                      value: 'new-thread' as const,
                      label: 'New thread each run',
                      sub: 'Start a clean conversation for each execution',
                    },
                    {
                      value: 'reuse-thread' as const,
                      label: 'Reuse dedicated thread',
                      sub: 'Append runs to a single ongoing conversation',
                    },
                  ].map(option => {
                    const isSelected = destination === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                        onClick={() => {
                          setDestination(option.value);
                          setOpenMenu(null);
                        }}
                      >
                        <span className="st-popover-item-copy">
                          <span className="st-popover-item-title">{option.label}</span>
                          <span className="st-popover-item-sub">{option.sub}</span>
                        </span>
                        {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <p className="st-field-hint">{destinationHint}</p>
          </div>

          {/* Project | Workspace */}
          <div className="st-field-grid">
            <div className="st-field">
              <span className="st-field-label" id={`${titleId}-project`}>Project</span>
              <div className="st-popover-anchor" data-st-menu-anchor>
                <button
                  type="button"
                  className="st-select-trigger"
                  aria-labelledby={`${titleId}-project`}
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'project'}
                  onClick={() => setOpenMenu(curr => (curr === 'project' ? null : 'project'))}
                >
                  <span className="st-select-trigger-value">
                    {selectedProject && (
                      <ProjectIconBadge
                        projectId={selectedProject.id}
                        name={selectedProject.name}
                        config={settingsMap[selectedProject.id]?.icon}
                        size="xs"
                      />
                    )}
                    <span className="st-select-trigger-text">
                      {selectedProject ? selectedProject.name : 'No project'}
                    </span>
                  </span>
                  <ChevronDown size={15} className="st-scope-chevron" aria-hidden="true" />
                </button>
                {openMenu === 'project' && (
                  <div className="st-popover is-full" role="listbox" aria-label="Task project">
                    {projects.map(project => {
                      const isSelected = project.id === projectId;
                      return (
                        <button
                          key={project.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => {
                            setProjectId(project.id);
                            setBaseBranch('');
                            setOpenMenu(null);
                          }}
                        >
                          <ProjectIconBadge
                            projectId={project.id}
                            name={project.name}
                            config={settingsMap[project.id]?.icon}
                            size="xs"
                          />
                          <span className="st-popover-item-copy">
                            <span className="st-popover-item-title">{project.name}</span>
                          </span>
                          {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                    {projects.length > 0 && <div className="st-popover-divider" role="separator" />}
                    <button
                      type="button"
                      role="option"
                      aria-selected={projectId === null}
                      className={`st-popover-item${projectId === null ? ' is-selected' : ''}`}
                      onClick={() => {
                        setProjectId(null);
                        setBaseBranch('');
                        setOpenMenu(null);
                      }}
                    >
                      <span className="st-popover-item-icon">
                        <Folder size={14} aria-hidden="true" />
                      </span>
                      <span className="st-popover-item-copy">
                        <span className="st-popover-item-title">No project</span>
                      </span>
                      {projectId === null && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="st-field">
              <span className="st-field-label" id={`${titleId}-workspace`}>Workspace</span>
              <div className="st-popover-anchor" data-st-menu-anchor>
                <button
                  type="button"
                  className="st-select-trigger"
                  aria-labelledby={`${titleId}-workspace`}
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'workspace'}
                  onClick={() => setOpenMenu(curr => (curr === 'workspace' ? null : 'workspace'))}
                >
                  <span className="st-select-trigger-value">
                    <span className="st-select-trigger-text">
                      {workspace === 'worktree' ? 'Create a new worktree' : 'Use project directory'}
                    </span>
                  </span>
                  <ChevronDown size={15} className="st-scope-chevron" aria-hidden="true" />
                </button>
                {openMenu === 'workspace' && (
                  <div className="st-popover is-full" role="listbox" aria-label="Workspace mode">
                    {[
                      {
                        value: 'worktree' as const,
                        label: 'Create a new worktree',
                        sub: 'Isolate changes in a fresh Git worktree',
                      },
                      {
                        value: 'current' as const,
                        label: 'Use project directory',
                        sub: 'Run directly in the existing checkout',
                      },
                    ].map(option => {
                      const isSelected = workspace === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => {
                            setWorkspace(option.value);
                            setOpenMenu(null);
                          }}
                        >
                          <span className="st-popover-item-copy">
                            <span className="st-popover-item-title">{option.label}</span>
                            <span className="st-popover-item-sub">{option.sub}</span>
                          </span>
                          {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Base branch (shown when Workspace creates a new worktree) */}
          {workspace === 'worktree' && (
            <div className="st-field">
              <span className="st-field-label" id={`${titleId}-branch`}>Base branch</span>
              <div className="st-popover-anchor" data-st-menu-anchor>
                <button
                  type="button"
                  className="st-select-trigger"
                  aria-labelledby={`${titleId}-branch`}
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'branch'}
                  onClick={() => setOpenMenu(curr => (curr === 'branch' ? null : 'branch'))}
                >
                  <span className="st-select-trigger-value">
                    <span className="st-select-trigger-icon">
                      <GitBranch size={15} aria-hidden="true" />
                    </span>
                    <span className="st-select-trigger-text">{selectedBranchLabel}</span>
                  </span>
                  <ChevronDown size={15} className="st-scope-chevron" aria-hidden="true" />
                </button>
                {openMenu === 'branch' && (
                  <div className="st-popover is-full" role="listbox" aria-label="Base branch">
                    {branchChoices.map(choice => {
                      const isSelected = (baseBranch || branchChoices[0]?.value) === choice.value;
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => {
                            setBaseBranch(choice.value);
                            setOpenMenu(null);
                          }}
                        >
                          <span className="st-popover-item-icon">
                            <GitBranch size={14} aria-hidden="true" />
                          </span>
                          <span className="st-popover-item-copy">
                            <span className="st-popover-item-title">{choice.label}</span>
                            {choice.subtitle && <span className="st-popover-item-sub">{choice.subtitle}</span>}
                          </span>
                          {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Prompt */}
          <div className="st-field">
            <label htmlFor={promptInputId} className="st-field-label">Prompt</label>
            <textarea
              id={promptInputId}
              className="st-textarea"
              placeholder="What should the agent do each time this runs?"
              value={prompt}
              onChange={event => {
                setPrompt(event.target.value);
                if (error) setError('');
              }}
            />
          </div>

          {/* Model pill button */}
          <div className="st-field">
            <span className="st-field-label" id={`${titleId}-model`}>Model</span>
            <div className="st-model-row">
              <div className="st-popover-anchor" data-st-menu-anchor>
                <button
                  type="button"
                  className="st-model-trigger"
                  aria-labelledby={`${titleId}-model`}
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'model'}
                  onClick={() => setOpenMenu(curr => (curr === 'model' ? null : 'model'))}
                >
                  <span className="st-model-trigger-icon">
                    <ProviderIcon
                      driver={selectedModel.driver || selectedModel.instanceId}
                      size={16}
                      badge={selectedModelBadge}
                    />
                  </span>
                  <span className="st-model-trigger-text">{selectedModel.label}</span>
                </button>
                {openMenu === 'model' && (
                  <div
                    className="st-popover is-up is-searchable"
                    role="listbox"
                    aria-label="Task model"
                    style={{ minWidth: 270 }}
                  >
                    <div className="st-popover-search">
                      <Search size={13} aria-hidden="true" />
                      <input
                        ref={modelSearchRef}
                        type="search"
                        aria-label="Filter models"
                        placeholder="Search models…"
                        value={modelQuery}
                        onChange={event => setModelQuery(event.target.value)}
                      />
                    </div>
                    {groupedModels.length === 0 ? (
                      <div className="st-popover-empty">
                        {modelOptions.length === 0 ? 'Using default model.' : 'No matching models.'}
                      </div>
                    ) : (
                      groupedModels.map(([group, items]) => (
                        <div key={group}>
                          <div className="st-popover-group-label">{group}</div>
                          {items.map(opt => {
                            const isSelected =
                              opt.model.instanceId === selectedModel.instanceId &&
                              opt.model.modelId === selectedModel.modelId &&
                              opt.model.providerId === selectedModel.providerId;
                            const badge =
                              opt.model.instanceId !== 'lmcode'
                                ? accountBadges.get(opt.model.instanceId)
                                : undefined;
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`st-popover-item${isSelected ? ' is-selected' : ''}`}
                                onClick={() => {
                                  setSelectedModel(opt.model);
                                  setOpenMenu(null);
                                }}
                              >
                                <span className="st-popover-item-icon">
                                  <ProviderIcon
                                    driver={opt.model.driver || opt.model.instanceId}
                                    size={15}
                                    badge={badge}
                                  />
                                </span>
                                <span className="st-popover-item-copy">
                                  <span className="st-popover-item-title">{opt.model.label}</span>
                                  {opt.subtitle && <span className="st-popover-item-sub">{opt.subtitle}</span>}
                                </span>
                                {isSelected && <Check size={14} className="st-popover-item-check" aria-hidden="true" />}
                              </button>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Schedule trigger builder */}
          <div className="st-field">
            <span className="st-field-label">Schedule</span>
            <div className="st-schedule-box">
              <div className="st-segmented" role="group" aria-label="Trigger type">
                {(
                  [
                    { id: 'interval', label: 'Interval' },
                    { id: 'fixed', label: 'Fixed time' },
                    { id: 'once', label: 'Once' },
                    { id: 'webhook', label: 'Webhook' },
                  ] as const
                ).map(mode => (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={schedule.kind === mode.id}
                    className={`st-seg-btn${schedule.kind === mode.id ? ' is-active' : ''}`}
                    onClick={() => handleScheduleKindChange(mode.id)}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>

              {schedule.kind === 'interval' && (
                <div className="st-schedule-inline">
                  <label htmlFor={intervalInputId}>Every</label>
                  <input
                    id={intervalInputId}
                    type="number"
                    min={1}
                    max={10080}
                    className="st-input st-number-input"
                    value={schedule.every}
                    onChange={event => {
                      const next = Math.max(1, Math.min(10080, Number(event.target.value) || 1));
                      setSchedule({ ...schedule, every: next });
                    }}
                  />
                  <select
                    aria-label="Interval unit"
                    className="st-unit-select"
                    value={schedule.unit}
                    onChange={event =>
                      setSchedule({ ...schedule, unit: event.target.value as IntervalUnit })
                    }
                  >
                    <option value="minutes">minutes</option>
                    <option value="hours">hours</option>
                    <option value="days">days</option>
                  </select>
                </div>
              )}

              {schedule.kind === 'fixed' && (
                <>
                  <div className="st-schedule-inline">
                    <label htmlFor={timeInputId}>At</label>
                    <input
                      id={timeInputId}
                      type="time"
                      className="st-input st-time-input"
                      value={schedule.time}
                      onChange={event => setSchedule({ ...schedule, time: event.target.value })}
                    />
                  </div>
                  <div className="st-day-pills" role="group" aria-label="Days of week">
                    {WEEKDAY_OPTIONS.map(day => {
                      const active = schedule.days.includes(day.value);
                      return (
                        <button
                          key={day.value}
                          type="button"
                          aria-label={day.label}
                          aria-pressed={active}
                          className={`st-day-btn${active ? ' is-active' : ''}`}
                          onClick={() => toggleWeekday(day.value)}
                        >
                          {day.short}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {schedule.kind === 'once' && (
                <div className="st-schedule-inline">
                  <label htmlFor={onceInputId}>Run at</label>
                  <input
                    id={onceInputId}
                    type="datetime-local"
                    className="st-input st-datetime-input"
                    value={schedule.runAt}
                    onChange={event => setSchedule({ ...schedule, runAt: event.target.value })}
                  />
                </div>
              )}

              {schedule.kind === 'webhook' && (
                <>
                  <div className="st-webhook-row">
                    <input
                      id={webhookInputId}
                      type="text"
                      readOnly
                      aria-label="Webhook endpoint preview"
                      className="st-input st-webhook-input"
                      value={webhookEndpointPreview(schedule.token)}
                    />
                    <button
                      type="button"
                      className="st-btn st-btn-secondary st-btn-sm"
                      onClick={() => void copyWebhookUrl(schedule.token)}
                    >
                      {copiedWebhook ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                      <span>{copiedWebhook ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      className="st-icon-btn"
                      aria-label="Regenerate webhook token"
                      title="Regenerate webhook token"
                      onClick={() => setSchedule({ kind: 'webhook', token: generateWebhookToken() })}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <p className="st-schedule-preview">
                    Inbound webhook delivery activates when the local scheduler service is connected.
                  </p>
                </>
              )}

              {schedule.kind !== 'webhook' && (
                <p className="st-schedule-preview">{formatNextRunLabel(schedule, true)}</p>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="st-modal-error" role="alert">
            {error}
          </div>
        )}

        <footer className="st-modal-footer">
          <button type="button" className="st-btn st-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-primary">
            {task ? 'Save changes' : 'Create task'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
