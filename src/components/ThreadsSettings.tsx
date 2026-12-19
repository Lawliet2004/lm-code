import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Gauge,
  Layers,
  RotateCcw,
  Shield,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { NATIVE_ACCESS_OPTIONS } from '../lib/agentModes';
import {
  updateProjectSettings,
  useProjectSettings,
  type ProjectDefaultModel,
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
import {
  RESPONSE_STREAMING_OPTIONS,
  isThreadSettingOverridden,
  resetScopedThreadSetting,
  resetThreadTextGenerationOverrides,
  resolveThreadSettings,
  updateGlobalThreadSettings,
  updateScopedThreadSetting,
  useThreadSettings,
  type ResponseStreamingMode,
  type TextGenerationModelConfig,
  type TextGenerationTier,
  type ThreadScopedKey,
} from '../lib/threadSettings';
import type { AccessMode, ModelSelection, Project, ProviderConnection } from '../lib/types';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { ProjectIconBadge } from './ProjectIconBadge';
import './ProjectsSettings.css';
import './ThreadsSettings.css';

type OpenPopover =
  | 'project'
  | 'env'
  | 'new-model'
  | 'new-effort'
  | 'permissions'
  | 'text-model'
  | 'text-effort'
  | null;

type EnvironmentScope = 'all' | 'local';

export interface ThreadsSettingsProps {
  projects: Project[];
  activeProjectId: string | null;
  activeProjectPath?: string;
  accessMode: AccessMode;
  providerHub?: ProviderHub;
  providers?: ProviderConnection[];
  preferredModel?: ModelSelection;
  runtimeModelPath?: string | null;
}

function effortLabel(effort: string | undefined, compact = true): string {
  if (!effort) return 'Default';
  if (compact) return COMPACT_EFFORT_LABELS[effort] || EFFORT_LABELS[effort] || effort;
  return EFFORT_LABELS[effort] || effort;
}

function tierLabel(tier: TextGenerationTier | undefined): string {
  return tier === 'fast' ? 'Fast' : 'Standard';
}

function PermissionGlyph({ mode }: { mode: AccessMode }) {
  if (mode === 'fullAccess') {
    return <ShieldOff size={14} className="threads-select-trigger-icon" aria-hidden="true" />;
  }
  if (mode === 'autoApprove') {
    return <ShieldCheck size={14} className="threads-select-trigger-icon" aria-hidden="true" />;
  }
  return <Shield size={14} className="threads-select-trigger-icon" aria-hidden="true" />;
}

function accessOptionLabel(mode: AccessMode): string {
  return NATIVE_ACCESS_OPTIONS.find(option => option.id === mode)?.label ?? 'Full access';
}

function OverrideBadge({
  overridden,
  projectName,
  label,
  onReset,
}: {
  overridden: boolean;
  projectName?: string;
  label: string;
  onReset?: () => void;
}) {
  if (overridden && onReset) {
    return (
      <button
        type="button"
        className="threads-override-indicator"
        title={`Overridden for ${projectName ?? 'this project'} — click to reset to default`}
        aria-label={`Reset ${label} override for ${projectName ?? 'this project'}`}
        onClick={onReset}
      >
        <Layers size={13} aria-hidden="true" />
      </button>
    );
  }
  return (
    <span className="threads-override-indicator" aria-hidden="true">
      <Layers size={13} />
    </span>
  );
}

interface ResolvedModelDisplay {
  label: string;
  driver: string;
  badge: string | null;
  effort: string;
  supportedEfforts: string[];
  tier?: TextGenerationTier;
  isOverride: boolean;
}

export function ThreadsSettings({
  projects,
  activeProjectId,
  activeProjectPath,
  accessMode,
  providerHub,
  providers,
  preferredModel,
  runtimeModelPath,
}: ThreadsSettingsProps) {
  const projectSettingsMap = useProjectSettings();
  const threadSettings = useThreadSettings();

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
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const selectedProject = useMemo(
    () => (selectedProjectId ? projects.find(p => p.id === selectedProjectId) ?? null : null),
    [projects, selectedProjectId],
  );

  useEffect(() => {
    if (selectedProjectId && !projects.some(p => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0]?.id ?? null);
    }
  }, [projects, selectedProjectId]);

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

  const effectiveProjectId = selectedProject?.id ?? null;
  const projectRecord = selectedProject ? projectSettingsMap[selectedProject.id] ?? {} : {};
  const scoped = useMemo(
    () => resolveThreadSettings(threadSettings, effectiveProjectId),
    [threadSettings, effectiveProjectId],
  );

  const [daysDraft, setDaysDraft] = useState(String(scoped.autoSettleInactiveDays));
  const [maxTitleLenDraft, setMaxTitleLenDraft] = useState(String(scoped.maxTitleLength));

  useEffect(() => {
    setDaysDraft(String(scoped.autoSettleInactiveDays));
  }, [scoped.autoSettleInactiveDays, effectiveProjectId]);

  useEffect(() => {
    setMaxTitleLenDraft(String(scoped.maxTitleLength));
  }, [scoped.maxTitleLength, effectiveProjectId]);

  // Connected agents & built-in LM Code model options.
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

  function resolveModelDisplay(
    override: ProjectDefaultModel | TextGenerationModelConfig | null | undefined,
    fallbackEffort?: string,
    fallbackTier?: TextGenerationTier,
  ): ResolvedModelDisplay {
    const overrideTier = override && 'tier' in override ? override.tier : undefined;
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
          badge: null,
          effort: override.effort ?? fallbackEffort ?? '',
          supportedEfforts: [],
          tier: overrideTier ?? fallbackTier,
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
        effort: override.effort ?? account?.instance.reasoningEffort ?? modelInfo?.defaultEffort ?? fallbackEffort ?? '',
        supportedEfforts: modelInfo?.supportedEfforts ?? [],
        tier: overrideTier ?? fallbackTier,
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
        effort: fallbackEffort ?? account?.instance.reasoningEffort ?? modelInfo?.defaultEffort ?? '',
        supportedEfforts: modelInfo?.supportedEfforts ?? [],
        tier: fallbackTier,
        isOverride: false,
      };
    }

    const activeProvider = preferredModel?.providerId
      ? providers?.find(p => p.id === preferredModel.providerId)
      : undefined;
    return {
      label: formatCompactModelName(globalDefaultSummary.modelLabel),
      driver: preferredModel?.providerId ? resolveApiProviderBrand(activeProvider) : 'lmcode',
      badge: null,
      effort: fallbackEffort ?? '',
      supportedEfforts: [],
      tier: fallbackTier,
      isOverride: false,
    };
  }

  const newThreadModelDisplay = useMemo(
    () => resolveModelDisplay(selectedProject ? projectRecord.newThreadModel : null),
    [selectedProject, projectRecord.newThreadModel, globalDefaultSummary, connectedInstances, accountBadges, providers, preferredModel],
  );

  const textGenModelDisplay = useMemo(
    () => resolveModelDisplay(scoped.textGenerationModel, 'low', 'standard'),
    [scoped.textGenerationModel, globalDefaultSummary, connectedInstances, accountBadges, providers, preferredModel],
  );

  const newThreadEffortOptions = newThreadModelDisplay.supportedEfforts.length > 0
    ? newThreadModelDisplay.supportedEfforts
    : ['', 'low', 'medium', 'high', 'xhigh'];

  const textGenEffortOptions = textGenModelDisplay.supportedEfforts.length > 0
    ? textGenModelDisplay.supportedEfforts
    : ['', 'low', 'medium', 'high', 'xhigh'];

  const workspaceMode: ProjectWorkspaceMode = selectedProject
    ? projectRecord.newThreadWorkspace ?? 'current'
    : 'current';
  const effectivePermissions: AccessMode = scoped.newThreadPermissions ?? accessMode;
  const activeStreaming =
    RESPONSE_STREAMING_OPTIONS.find(option => option.id === scoped.responseStreaming)
    ?? RESPONSE_STREAMING_OPTIONS[0];

  const isOverridden = (key: ThreadScopedKey) =>
    isThreadSettingOverridden(threadSettings, effectiveProjectId, key);

  const hasTextGenOverride = Boolean(
    effectiveProjectId && (
      isOverridden('textGenerationModel') ||
      isOverridden('autoGenerateTitles') ||
      isOverridden('maxTitleLength') ||
      isOverridden('titleInstructions') ||
      isOverridden('responseStreaming')
    ),
  );

  function renderOverrideIndicator(key: ThreadScopedKey, label: string) {
    const overridden = isOverridden(key);
    return (
      <OverrideBadge
        overridden={overridden}
        projectName={selectedProject?.name}
        label={label}
        onReset={
          effectiveProjectId && overridden
            ? () => resetScopedThreadSetting(effectiveProjectId, key)
            : undefined
        }
      />
    );
  }

  function handleSelectNewThreadModel(selection: ProjectDefaultModel | null) {
    if (!selectedProject) return;
    updateProjectSettings(selectedProject.id, { newThreadModel: selection });
    setOpenPopover(null);
  }

  function handleSelectNewThreadEffort(nextEffort: string) {
    if (!selectedProject) return;
    const base: ProjectDefaultModel = projectRecord.newThreadModel ?? {
      instanceId: globalDefaultSummary.instanceId,
      modelId: globalDefaultSummary.modelId,
      providerId: globalDefaultSummary.isBuiltIn ? preferredModel?.providerId ?? null : null,
      label: globalDefaultSummary.modelLabel,
      driver: newThreadModelDisplay.driver,
    };
    updateProjectSettings(selectedProject.id, {
      newThreadModel: { ...base, effort: nextEffort },
    });
    setOpenPopover(null);
  }

  function handleSelectTextGenModel(selection: TextGenerationModelConfig | null) {
    updateScopedThreadSetting(effectiveProjectId, 'textGenerationModel', selection);
    setOpenPopover(null);
  }

  function handleSelectTextGenEffort(nextEffort: string) {
    const base: TextGenerationModelConfig = scoped.textGenerationModel ?? {
      instanceId: globalDefaultSummary.instanceId,
      modelId: globalDefaultSummary.modelId,
      providerId: globalDefaultSummary.isBuiltIn ? preferredModel?.providerId ?? null : null,
      label: globalDefaultSummary.modelLabel,
      driver: textGenModelDisplay.driver,
      tier: textGenModelDisplay.tier ?? 'standard',
    };
    updateScopedThreadSetting(effectiveProjectId, 'textGenerationModel', {
      ...base,
      effort: nextEffort,
    });
    setOpenPopover(null);
  }

  function handleSelectTextGenTier(nextTier: TextGenerationTier) {
    const base: TextGenerationModelConfig = scoped.textGenerationModel ?? {
      instanceId: globalDefaultSummary.instanceId,
      modelId: globalDefaultSummary.modelId,
      providerId: globalDefaultSummary.isBuiltIn ? preferredModel?.providerId ?? null : null,
      label: globalDefaultSummary.modelLabel,
      driver: textGenModelDisplay.driver,
      effort: textGenModelDisplay.effort || 'low',
    };
    updateScopedThreadSetting(effectiveProjectId, 'textGenerationModel', {
      ...base,
      tier: nextTier,
    });
    setOpenPopover(null);
  }

  function commitInactiveDays(raw: string) {
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 1) {
      setDaysDraft(String(scoped.autoSettleInactiveDays));
      return;
    }
    const clamped = Math.min(365, Math.max(1, parsed));
    setDaysDraft(String(clamped));
    updateScopedThreadSetting(effectiveProjectId, 'autoSettleInactiveDays', clamped);
  }

  function commitMaxTitleLength(raw: string) {
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 16) {
      setMaxTitleLenDraft(String(scoped.maxTitleLength));
      return;
    }
    const clamped = Math.min(160, Math.max(16, parsed));
    setMaxTitleLenDraft(String(clamped));
    updateScopedThreadSetting(effectiveProjectId, 'maxTitleLength', clamped);
  }

  function renderModelListbox({
    ariaLabel,
    defaultLabel,
    current,
    onSelect,
    includeTier,
  }: {
    ariaLabel: string;
    defaultLabel: string;
    current: ProjectDefaultModel | TextGenerationModelConfig | null | undefined;
    onSelect: (selection: TextGenerationModelConfig | null) => void;
    includeTier?: boolean;
  }) {
    const isUsingDefault = !current;
    const preserveTier = includeTier
      ? (current && 'tier' in current ? current.tier : undefined) ?? 'standard'
      : undefined;
    return (
      <div className="projects-popover projects-popover-right" role="listbox" aria-label={ariaLabel}>
        <button
          type="button"
          role="option"
          aria-selected={isUsingDefault}
          className={`projects-popover-item${isUsingDefault ? ' is-selected' : ''}`}
          onClick={() => onSelect(null)}
        >
          <span className="projects-popover-item-copy">
            <span className="projects-popover-item-title">{defaultLabel}</span>
            <span className="projects-popover-item-sub">
              {globalDefaultSummary.providerLabel} · {globalDefaultSummary.modelLabel}
            </span>
          </span>
          {isUsingDefault && (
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
                current?.instanceId === account.instance.id &&
                (current?.modelId ?? '') === model.id;
              return (
                <button
                  key={`${account.instance.id}:${model.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                  onClick={() =>
                    onSelect({
                      instanceId: account.instance.id,
                      modelId: model.id,
                      providerId: null,
                      label: model.name,
                      driver: account.driver,
                      effort: model.defaultEffort || account.instance.reasoningEffort || (includeTier ? 'low' : ''),
                      ...(preserveTier ? { tier: preserveTier } : {}),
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
                current?.instanceId === 'lmcode' &&
                (current?.providerId ?? null) === (opt.selection.providerId ?? null) &&
                (current?.modelId ?? '') === opt.selection.modelId;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                  onClick={() =>
                    onSelect({
                      instanceId: 'lmcode',
                      providerId: opt.selection.providerId,
                      modelId: opt.selection.modelId,
                      label: opt.label,
                      driver: opt.selection.providerId ? resolveApiProviderBrand(provider) : 'lmcode',
                      ...(preserveTier ? { tier: preserveTier } : {}),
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
    );
  }

  return (
    <div className="settings-page threads-settings-page">
      {/* Centered Scope Bar */}
      <div className="projects-scope-bar" role="region" aria-label="Thread settings scope">
        <span className="projects-scope-label">Applying settings for</span>
        <div className="projects-popover-anchor">
          <button
            type="button"
            className={`projects-scope-trigger${selectedProject ? '' : ' is-env'}`}
            aria-label="Select project"
            aria-haspopup="listbox"
            aria-expanded={openPopover === 'project'}
            onClick={() => setOpenPopover(curr => (curr === 'project' ? null : 'project'))}
          >
            {selectedProject && (
              <ProjectIconBadge
                projectId={selectedProject.id}
                name={selectedProject.name}
                config={projectRecord.icon}
                size="sm"
              />
            )}
            <span className="projects-scope-trigger-label">
              {selectedProject ? selectedProject.name : 'All projects'}
            </span>
            <ChevronDown size={14} className="projects-scope-chevron" aria-hidden="true" />
          </button>

          {openPopover === 'project' && (
            <div className="projects-popover" role="listbox" aria-label="Projects">
              <button
                type="button"
                role="option"
                aria-selected={!selectedProject}
                className={`projects-popover-item${!selectedProject ? ' is-selected' : ''}`}
                onClick={() => {
                  setSelectedProjectId(null);
                  setOpenPopover(null);
                }}
              >
                <span className="projects-popover-item-copy">
                  <span className="projects-popover-item-title">All projects</span>
                  <span className="projects-popover-item-sub">Global defaults</span>
                </span>
                {!selectedProject && (
                  <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                )}
              </button>

              {projects.length > 0 && (
                <>
                  <div className="projects-popover-divider" role="separator" />
                  {projects.map(project => {
                    const entrySettings = projectSettingsMap[project.id];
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

      {/* New projects */}
      <section className="projects-section" aria-labelledby="threads-new-projects-heading">
        <h2 id="threads-new-projects-heading" className="projects-section-heading">
          New projects
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="threads-add-project-starts-in" className="projects-row-title">
                Add project starts in
              </label>
              <p className="projects-row-desc">
                Leave empty to use &ldquo;~/&rdquo; when the Add Project browser opens.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-add-project-starts-in"
                type="text"
                className="threads-path-input"
                placeholder="~/"
                value={threadSettings.addProjectStartsIn}
                onChange={e => updateGlobalThreadSettings({ addProjectStartsIn: e.target.value })}
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-clone-host-folders">Clone into host folders</label>
                {renderOverrideIndicator('cloneIntoHostFolders', 'Clone into host folders')}
              </span>
              <p className="projects-row-desc">
                Clones go to github.com/owner/repo under the folder above, like ghq.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-clone-host-folders"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Clone into host folders"
                checked={scoped.cloneIntoHostFolders}
                onChange={e =>
                  updateScopedThreadSetting(effectiveProjectId, 'cloneIntoHostFolders', e.target.checked)
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* New threads */}
      <section className="projects-section" aria-labelledby="threads-new-threads-heading">
        <h2 id="threads-new-threads-heading" className="projects-section-heading">
          New threads
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                Model
                <OverrideBadge
                  overridden={Boolean(selectedProject && projectRecord.newThreadModel)}
                  projectName={selectedProject?.name}
                  label="Model"
                  onReset={
                    selectedProject && projectRecord.newThreadModel
                      ? () => updateProjectSettings(selectedProject.id, { newThreadModel: null })
                      : undefined
                  }
                />
              </span>
              <p className="projects-row-desc">
                {selectedProject
                  ? 'Model for new threads in this project.'
                  : 'Default model for new threads.'}
              </p>
            </div>
            <div className="projects-row-controls">
              <div className="projects-popover-anchor">
                <button
                  type="button"
                  className="projects-btn projects-btn-model"
                  aria-label="Model for new threads"
                  aria-haspopup="listbox"
                  aria-expanded={openPopover === 'new-model'}
                  disabled={!selectedProject}
                  title={selectedProject ? undefined : 'Select a project above to override the global default model'}
                  onClick={() => setOpenPopover(curr => (curr === 'new-model' ? null : 'new-model'))}
                >
                  <span className="projects-btn-model-icon" aria-hidden="true">
                    <ProviderIcon
                      driver={newThreadModelDisplay.driver}
                      size={16}
                      badge={newThreadModelDisplay.badge}
                    />
                  </span>
                  <span>{newThreadModelDisplay.label}</span>
                </button>

                {openPopover === 'new-model' && selectedProject &&
                  renderModelListbox({
                    ariaLabel: 'Choose model for new threads',
                    defaultLabel: 'Use global default',
                    current: projectRecord.newThreadModel,
                    onSelect: selection => handleSelectNewThreadModel(selection),
                  })}
              </div>

              <div className="projects-popover-anchor">
                <button
                  type="button"
                  className="projects-btn projects-btn-effort"
                  aria-label="Reasoning effort for new threads"
                  aria-haspopup="listbox"
                  aria-expanded={openPopover === 'new-effort'}
                  disabled={!selectedProject}
                  onClick={() => setOpenPopover(curr => (curr === 'new-effort' ? null : 'new-effort'))}
                >
                  <Gauge size={14} aria-hidden="true" />
                  <span>{effortLabel(newThreadModelDisplay.effort, true)}</span>
                </button>

                {openPopover === 'new-effort' && selectedProject && (
                  <div
                    className="projects-popover projects-popover-right"
                    role="listbox"
                    aria-label="Choose reasoning effort for new threads"
                  >
                    {newThreadEffortOptions.map(level => {
                      const isSelected = (newThreadModelDisplay.effort || '') === level;
                      return (
                        <button
                          key={level || 'default'}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => handleSelectNewThreadEffort(level)}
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
              <span className="projects-row-title">
                Permissions
                {renderOverrideIndicator('newThreadPermissions', 'Permissions')}
              </span>
              <p className="projects-row-desc">
                {selectedProject
                  ? 'Permissions for new threads in this project.'
                  : 'Default permissions for new threads.'}
              </p>
            </div>
            <div className="projects-row-controls">
              <div className="projects-popover-anchor">
                <button
                  type="button"
                  className="threads-select-trigger"
                  aria-label="Permissions for new threads"
                  aria-haspopup="listbox"
                  aria-expanded={openPopover === 'permissions'}
                  onClick={() => setOpenPopover(curr => (curr === 'permissions' ? null : 'permissions'))}
                >
                  <span className="threads-select-trigger-main">
                    <PermissionGlyph mode={effectivePermissions} />
                    <span>{accessOptionLabel(effectivePermissions)}</span>
                  </span>
                  <ChevronDown size={14} className="projects-scope-chevron" aria-hidden="true" />
                </button>

                {openPopover === 'permissions' && (
                  <div
                    className="projects-popover projects-popover-right"
                    role="listbox"
                    aria-label="Choose permissions for new threads"
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={scoped.newThreadPermissions === null}
                      className={`projects-popover-item${scoped.newThreadPermissions === null ? ' is-selected' : ''}`}
                      onClick={() => {
                        updateScopedThreadSetting(effectiveProjectId, 'newThreadPermissions', null);
                        setOpenPopover(null);
                      }}
                    >
                      <span className="projects-popover-item-copy">
                        <span className="projects-popover-item-title">Use global default</span>
                        <span className="projects-popover-item-sub">
                          {accessOptionLabel(accessMode)}
                        </span>
                      </span>
                      {scoped.newThreadPermissions === null && (
                        <Check size={14} className="projects-popover-item-check" aria-hidden="true" />
                      )}
                    </button>
                    <div className="projects-popover-divider" role="separator" />
                    {NATIVE_ACCESS_OPTIONS.map(option => {
                      const mode = option.id as AccessMode;
                      const isSelected = scoped.newThreadPermissions === mode;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => {
                            updateScopedThreadSetting(effectiveProjectId, 'newThreadPermissions', mode);
                            setOpenPopover(null);
                          }}
                        >
                          <PermissionGlyph mode={mode} />
                          <span className="projects-popover-item-copy">
                            <span className="projects-popover-item-title">{option.label}</span>
                            <span className="projects-popover-item-sub">{option.badge}</span>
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
              <span className="projects-row-title">
                <label htmlFor="threads-workspace-select">Workspace</label>
                <OverrideBadge
                  overridden={Boolean(selectedProject && projectRecord.newThreadWorkspace)}
                  projectName={selectedProject?.name}
                  label="Workspace"
                  onReset={
                    selectedProject && projectRecord.newThreadWorkspace
                      ? () => updateProjectSettings(selectedProject.id, { newThreadWorkspace: undefined })
                      : undefined
                  }
                />
              </span>
              <p className="projects-row-desc">
                {selectedProject
                  ? 'Where new threads in this project start.'
                  : 'Where new threads start.'}
              </p>
            </div>
            <div className="projects-row-controls">
              <select
                id="threads-workspace-select"
                className="projects-select"
                value={workspaceMode}
                disabled={!selectedProject}
                onChange={e => {
                  if (!selectedProject) return;
                  updateProjectSettings(selectedProject.id, {
                    newThreadWorkspace: e.target.value as ProjectWorkspaceMode,
                  });
                }}
              >
                <option value="current">Current checkout</option>
                <option value="worktree">New worktree</option>
                <option value="ask">Ask every time</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Usage limits */}
      <section className="projects-section" aria-labelledby="threads-usage-limits-heading">
        <h2 id="threads-usage-limits-heading" className="projects-section-heading">
          Usage limits
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="threads-resume-usage-limits" className="projects-row-title">
                Resume after usage limits
              </label>
              <p className="projects-row-desc">
                Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-resume-usage-limits"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Resume after usage limits"
                checked={threadSettings.resumeAfterUsageLimits}
                onChange={e =>
                  updateGlobalThreadSettings({ resumeAfterUsageLimits: e.target.checked })
                }
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <label htmlFor="threads-snooze-usage-limits" className="projects-row-title">
                Snooze until limits reset
              </label>
              <p className="projects-row-desc">
                Snooze threads until their usage limits reset. Enable auto-resume to continue the agent after the reset.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-snooze-usage-limits"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Snooze until limits reset"
                checked={threadSettings.snoozeUntilLimitsReset}
                onChange={e =>
                  updateGlobalThreadSettings({ snoozeUntilLimitsReset: e.target.checked })
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* Auto-settle */}
      <section className="projects-section" aria-labelledby="threads-auto-settle-heading">
        <h2 id="threads-auto-settle-heading" className="projects-section-heading">
          Auto-settle
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-auto-settle-merged">Auto-settle merged threads</label>
                {renderOverrideIndicator('autoSettleMerged', 'Auto-settle merged threads')}
              </span>
              <p className="projects-row-desc">
                Settle a thread when its pull request merges. Closed pull requests still settle automatically.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-auto-settle-merged"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Auto-settle merged threads"
                checked={scoped.autoSettleMerged}
                onChange={e =>
                  updateScopedThreadSetting(effectiveProjectId, 'autoSettleMerged', e.target.checked)
                }
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-auto-settle-inactive">Auto-settle inactive threads</label>
                {renderOverrideIndicator('autoSettleInactive', 'Auto-settle inactive threads')}
              </span>
              <p className="projects-row-desc">
                Sidebar threads with no activity for this long settle automatically.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-auto-settle-inactive"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Auto-settle inactive threads"
                checked={scoped.autoSettleInactive}
                onChange={e =>
                  updateScopedThreadSetting(effectiveProjectId, 'autoSettleInactive', e.target.checked)
                }
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-inactive-days">Days of inactivity before auto-settle</label>
                {renderOverrideIndicator('autoSettleInactiveDays', 'Days of inactivity before auto-settle')}
              </span>
              <p className="projects-row-desc">
                Any new activity un-settles a thread automatically.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-inactive-days"
                type="number"
                min={1}
                max={365}
                step={1}
                className="threads-number-input"
                aria-label="Days of inactivity before auto-settle"
                disabled={!scoped.autoSettleInactive}
                value={daysDraft}
                onChange={e => {
                  const next = e.target.value;
                  setDaysDraft(next);
                  const parsed = Math.round(Number(next));
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 365) {
                    updateScopedThreadSetting(effectiveProjectId, 'autoSettleInactiveDays', parsed);
                  }
                }}
                onBlur={() => commitInactiveDays(daysDraft)}
              />
            </div>
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-keep-pr">Keep threads with a PR</label>
                {renderOverrideIndicator('keepThreadsWithPr', 'Keep threads with a PR')}
              </span>
              <p className="projects-row-desc">
                Inactivity does not settle threads with a pull request. Merge and close still do.
              </p>
            </div>
            <div className="projects-row-controls">
              <input
                id="threads-keep-pr"
                type="checkbox"
                role="switch"
                className="switch projects-switch"
                aria-label="Keep threads with a PR"
                checked={scoped.keepThreadsWithPr}
                onChange={e =>
                  updateScopedThreadSetting(effectiveProjectId, 'keepThreadsWithPr', e.target.checked)
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* Text generation */}
      <section className="projects-section" aria-labelledby="threads-text-gen-heading">
        <h2 id="threads-text-gen-heading" className="projects-section-heading">
          Text generation
        </h2>
        <div className="projects-card">
          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                Text generation model
                {renderOverrideIndicator('textGenerationModel', 'Text generation model')}
              </span>
              <p className="projects-row-desc">
                For thread titles and other generated text. Source control has its own setting. Text generators from Providers also appear here.
              </p>
            </div>
            <div className="projects-row-controls">
              <div className="projects-popover-anchor">
                <button
                  type="button"
                  className="projects-btn projects-btn-model"
                  aria-label="Text generation model"
                  aria-haspopup="listbox"
                  aria-expanded={openPopover === 'text-model'}
                  onClick={() => setOpenPopover(curr => (curr === 'text-model' ? null : 'text-model'))}
                >
                  <span className="projects-btn-model-icon" aria-hidden="true">
                    <ProviderIcon
                      driver={textGenModelDisplay.driver}
                      size={16}
                      badge={textGenModelDisplay.badge}
                    />
                  </span>
                  <span>{textGenModelDisplay.label}</span>
                </button>

                {openPopover === 'text-model' &&
                  renderModelListbox({
                    ariaLabel: 'Choose text generation model',
                    defaultLabel: 'Use global default',
                    current: scoped.textGenerationModel,
                    onSelect: selection => handleSelectTextGenModel(selection),
                    includeTier: true,
                  })}
              </div>

              <div className="projects-popover-anchor">
                <button
                  type="button"
                  className="projects-btn projects-btn-effort"
                  aria-label="Text generation effort and speed"
                  aria-haspopup="listbox"
                  aria-expanded={openPopover === 'text-effort'}
                  onClick={() => setOpenPopover(curr => (curr === 'text-effort' ? null : 'text-effort'))}
                >
                  <Gauge size={14} aria-hidden="true" />
                  <span className="threads-effort-label">
                    {effortLabel(textGenModelDisplay.effort, true)} · {tierLabel(textGenModelDisplay.tier)}
                  </span>
                </button>

                {openPopover === 'text-effort' && (
                  <div
                    className="projects-popover projects-popover-right"
                    role="listbox"
                    aria-label="Choose text generation effort and speed"
                  >
                    <div className="projects-popover-group-label">Effort</div>
                    {textGenEffortOptions.map(level => {
                      const isSelected = (textGenModelDisplay.effort || '') === level;
                      return (
                        <button
                          key={level || 'default'}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => handleSelectTextGenEffort(level)}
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
                    <div className="projects-popover-divider" role="separator" />
                    <div className="projects-popover-group-label">Speed tier</div>
                    {(['standard', 'fast'] as const).map(tier => {
                      const activeTier = textGenModelDisplay.tier ?? 'standard';
                      const isSelected = activeTier === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`projects-popover-item${isSelected ? ' is-selected' : ''}`}
                          onClick={() => handleSelectTextGenTier(tier)}
                        >
                          <span className="projects-popover-item-copy">
                            <span className="projects-popover-item-title">{tierLabel(tier)}</span>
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

          <div>
            <button
              type="button"
              className="threads-advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen(open => !open)}
            >
              {advancedOpen ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              <span>Advanced</span>
            </button>

            {advancedOpen && (
              <div className="threads-advanced-panel">
                <div className="projects-row">
                  <div className="projects-row-copy">
                    <span className="projects-row-title">
                      <label htmlFor="threads-auto-generate-titles">Auto-generate thread titles</label>
                      {renderOverrideIndicator('autoGenerateTitles', 'Auto-generate thread titles')}
                    </span>
                    <p className="projects-row-desc">
                      Automatically summarize the opening prompt into a short thread title.
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="threads-auto-generate-titles"
                      type="checkbox"
                      role="switch"
                      className="switch projects-switch"
                      aria-label="Auto-generate thread titles"
                      checked={scoped.autoGenerateTitles}
                      onChange={e =>
                        updateScopedThreadSetting(effectiveProjectId, 'autoGenerateTitles', e.target.checked)
                      }
                    />
                  </div>
                </div>

                <div className="projects-row">
                  <div className="projects-row-copy">
                    <span className="projects-row-title">
                      <label htmlFor="threads-max-title-length">Max title length</label>
                      {renderOverrideIndicator('maxTitleLength', 'Max title length')}
                    </span>
                    <p className="projects-row-desc">
                      Maximum character target for generated thread titles (16–160).
                    </p>
                  </div>
                  <div className="projects-row-controls">
                    <input
                      id="threads-max-title-length"
                      type="number"
                      min={16}
                      max={160}
                      step={4}
                      className="threads-number-input"
                      aria-label="Max title length"
                      value={maxTitleLenDraft}
                      onChange={e => {
                        const next = e.target.value;
                        setMaxTitleLenDraft(next);
                        const parsed = Math.round(Number(next));
                        if (Number.isFinite(parsed) && parsed >= 16 && parsed <= 160) {
                          updateScopedThreadSetting(effectiveProjectId, 'maxTitleLength', parsed);
                        }
                      }}
                      onBlur={() => commitMaxTitleLength(maxTitleLenDraft)}
                    />
                  </div>
                </div>

                {hasTextGenOverride && effectiveProjectId && (
                  <div className="threads-advanced-reset">
                    <button
                      type="button"
                      className="projects-btn"
                      onClick={() => resetThreadTextGenerationOverrides(effectiveProjectId)}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Reset text generation overrides</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="threads-row-stacked">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-title-instructions">Thread title instructions</label>
                {renderOverrideIndicator('titleInstructions', 'Thread title instructions')}
              </span>
              <p className="projects-row-desc">
                Appended to the prompt for new and regenerated thread titles.
              </p>
            </div>
            <textarea
              id="threads-title-instructions"
              className="threads-textarea"
              rows={3}
              placeholder="Keep titles to a few words. Lead with the main subject."
              value={scoped.titleInstructions}
              onChange={e =>
                updateScopedThreadSetting(effectiveProjectId, 'titleInstructions', e.target.value)
              }
            />
          </div>

          <div className="projects-row">
            <div className="projects-row-copy">
              <span className="projects-row-title">
                <label htmlFor="threads-response-streaming">Response streaming</label>
                {renderOverrideIndicator('responseStreaming', 'Response streaming')}
              </span>
              <p className="projects-row-desc">{activeStreaming.description}</p>
            </div>
            <div className="projects-row-controls">
              <select
                id="threads-response-streaming"
                className="projects-select"
                value={scoped.responseStreaming}
                onChange={e =>
                  updateScopedThreadSetting(
                    effectiveProjectId,
                    'responseStreaming',
                    e.target.value as ResponseStreamingMode,
                  )
                }
              >
                {RESPONSE_STREAMING_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
