import { useState } from 'react';
import { errorMessage } from '../lib/api';
import { NATIVE_ACCESS_OPTIONS } from '../lib/agentModes';
import { updateProjectSettings, useProjectSettings, type ProjectDefaultModel } from '../lib/projectSettings';
import { isThreadSettingOverridden, resetScopedThreadSetting, resolveThreadSettings, updateScopedThreadSetting, useThreadSettings } from '../lib/threadSettings';
import type { AccessMode, ModelSelection } from '../lib/types';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { effortName, ModelChoice, useModels, type ModelSources } from './ModelChoice';
import { Choice } from './ui/Fields';
import { Select } from './ui/Select';

export type SetDefaultModel = (instanceId: string, options?: { modelId?: string; preferredModel?: ModelSelection; applyToDraft?: boolean }) => Promise<void>;
export const WHERE_THREADS_WORK = [
  { value: 'current', label: 'Current checkout' }, { value: 'worktree', label: 'New worktree' }, { value: 'ask', label: 'Ask each time' },
] as const;
const LAST = 'last';

/** What a new thread starts with, for every project or for one. */
export function NewThreadDefaults({ project, sources, onSetDefault }: { project: string | null; sources: ModelSources; onSetDefault?: SetDefaultModel }) {
  const threads = useThreadSettings();
  const saved = useProjectSettings();
  const models = useModels(sources);
  const [error, setError] = useState('');
  const settings = resolveThreadSettings(threads, project);
  const own = (key: Parameters<typeof isThreadSettingOverridden>[2]) => isThreadSettingOverridden(threads, project, key);
  const note = (set: boolean) => (project ? (set ? 'Set for this project' : undefined) : undefined);
  const chosen = project ? saved[project]?.newThreadModel ?? null : null;
  const usual = models.usual.name;
  const model = chosen ?? models.usual.model;
  const entry = models.find(model);

  function choose(next: ProjectDefaultModel | null) {
    setError('');
    if (project) { updateProjectSettings(project, { newThreadModel: next }); return; }
    if (!next || !onSetDefault) return;
    const done = next.instanceId === 'lmcode'
      ? onSetDefault('lmcode', { preferredModel: { providerId: next.providerId ?? null, modelId: next.modelId ?? '' }, applyToDraft: true })
      : onSetDefault(next.instanceId, { modelId: next.modelId, applyToDraft: true });
    void done.catch(reason => setError(errorMessage(reason)));
  }
  const efforts = entry?.efforts ?? [];
  const where = settings.newThreadWorkspace;
  return <SettingsSection title="New threads" description={project ? 'What a new thread in this project starts with.' : 'What a new thread starts with. A project can have its own.'}>
    <SettingsRow title="Agent and model" note={note(!!chosen)} onReset={project && chosen ? () => choose(null) : undefined} resetLabel="Use the same as all projects"
      description={error ? <span role="alert">{error}</span> : 'You can still change it in the composer for a single thread.'}
      control={id => <ModelChoice id={id} label="Agent and model" value={project ? chosen : model} models={models} onChange={choose}
        defaultLabel={project ? `Same as all projects (${usual})` : undefined} disabled={!project && !onSetDefault} />} />
    {project && efforts.length > 0 && <SettingsRow title="Reasoning effort" description="Higher effort thinks longer before it answers."
      control={id => <Select id={id} label="Reasoning effort" value={chosen?.effort ?? ''} onChange={effort => choose({ ...(chosen ?? model), effort: effort || undefined })}
        options={[{ value: '', label: entry?.effort ? `Its default (${effortName(entry.effort)})` : 'Its default' }, ...efforts.map(value => ({ value, label: effortName(value) }))]} />} />}
    <SettingsRow title="When its account is used up" note={note(own('fallbackModel'))}
      description={settings.fallbackModel ? 'New threads start with this model until the usage of the account resets.' : 'New threads wait for the usage of the account to reset.'}
      onReset={project ? (own('fallbackModel') ? () => resetScopedThreadSetting(project, 'fallbackModel') : undefined) : undefined}
      control={id => <ModelChoice id={id} label="When its account is used up" value={settings.fallbackModel} models={models} onChange={value => updateScopedThreadSetting(project, 'fallbackModel', value)}
        defaultLabel="Do not switch" />} />
    <SettingsRow title="Permissions" note={note(own('newThreadPermissions'))} description="For API models. Connected agents use the permissions of their account."
      onReset={project ? (own('newThreadPermissions') ? () => resetScopedThreadSetting(project, 'newThreadPermissions') : undefined)
        : settings.newThreadPermissions ? () => updateScopedThreadSetting(null, 'newThreadPermissions', null) : undefined}
      control={id => <Select id={id} label="Permissions" value={settings.newThreadPermissions ?? LAST}
        onChange={value => updateScopedThreadSetting(project, 'newThreadPermissions', value === LAST ? null : value as AccessMode)}
        options={[{ value: LAST, label: 'Same as last time', hint: 'Keeps what you used most recently' }, ...NATIVE_ACCESS_OPTIONS.map(option => ({ value: option.id, label: option.label, hint: option.desc }))]} />} />
    <SettingsRow title="Work in" note={note(own('newThreadWorkspace'))}
      description={where === 'worktree' ? 'Each thread gets its own copy of the project on a new branch.' : where === 'ask' ? 'You choose in the composer before the first message.' : 'Threads share the project folder and its branch.'}
      onReset={project ? (own('newThreadWorkspace') ? () => resetScopedThreadSetting(project, 'newThreadWorkspace') : undefined)
        : where !== 'current' ? () => updateScopedThreadSetting(null, 'newThreadWorkspace', 'current') : undefined}
      control={<Choice label="Work in" value={where} options={WHERE_THREADS_WORK} onChange={value => updateScopedThreadSetting(project, 'newThreadWorkspace', value)} />} />
  </SettingsSection>;
}
