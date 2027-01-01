import { useState } from 'react';
import {
  DEFAULT_THREAD_SCOPED_SETTINGS, isThreadSettingOverridden, resetScopedThreadSetting, resolveThreadSettings, RESPONSE_STREAMING_OPTIONS,
  updateGlobalThreadSettings, updateScopedThreadSetting, useThreadSettings, type ThreadScopedKey, type ThreadScopedSettings,
} from '../lib/threadSettings';
import { updateAppSettings, useAppSettings } from '../lib/appSettings';
import type { Project } from '../lib/types';
import { ProjectScope, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ModelChoice, useModels, type ModelSources } from './ModelChoice';
import { NewThreadDefaults, type SetDefaultModel } from './NewThreadDefaults';
import { SnoozeSettings } from './SnoozeSettings';
import { Choice, NumberField, Switch, TextArea } from './ui/Fields';
import { Select } from './ui/Select';

const DAYS = (value: number) => (value === 1 ? 'day' : 'days');
const OPEN_AT = [{ value: 'end', label: 'The end' }, { value: 'question', label: 'My last message' }] as const;
const STREAMING = RESPONSE_STREAMING_OPTIONS.map(({ id, label, description }) => ({ value: id, label, hint: description }));

export function ThreadsSettings({ projects, sources, onSetDefault }: { projects: Project[]; sources: ModelSources; onSetDefault?: SetDefaultModel }) {
  const state = useThreadSettings(), app = useAppSettings();
  const [project, setProject] = useState<string | null>(null);
  const known = projects.some(item => item.id === project) ? project : null;
  const settings = resolveThreadSettings(state, known);
  const api = useModels(sources, 'api');

  /** What every scoped row shares: its remark, how to undo it, and how to save. */
  function scoped<K extends ThreadScopedKey>(key: K) {
    const own = isThreadSettingOverridden(state, known, key);
    const changed = known ? own : JSON.stringify(settings[key]) !== JSON.stringify(DEFAULT_THREAD_SCOPED_SETTINGS[key]);
    return {
      row: {
        note: own ? 'Set for this project' : undefined,
        resetLabel: known ? 'Use the same as all projects' : undefined,
        onReset: changed ? () => { if (known) resetScopedThreadSetting(known, key); else updateScopedThreadSetting(null, key, DEFAULT_THREAD_SCOPED_SETTINGS[key]); } : undefined,
      },
      save: (value: ThreadScopedSettings[K]) => { updateScopedThreadSetting(known, key, value); },
    };
  }
  const titles = scoped('autoGenerateTitles'), model = scoped('textGenerationModel'), length = scoped('maxTitleLength'), wishes = scoped('titleInstructions');
  const streaming = scoped('responseStreaming'), merged = scoped('autoSettleMerged'), idle = scoped('autoSettleInactive'), days = scoped('autoSettleInactiveDays'), keep = scoped('keepThreadsWithPr'), next = scoped('suggestNext');
  const named = settings.autoGenerateTitles;
  return <SettingsPage title="Threads" description="How threads start, get their names and make room when they are done."
    scope={<ProjectScope projects={projects} value={known} onChange={setProject} />}>
    <NewThreadDefaults project={known} sources={sources} onSetDefault={onSetDefault} />

    <SettingsSection title="Names">
      <SettingsRow {...titles.row} title="Name threads automatically" description="Off keeps the first words of your message."
        control={id => <Switch id={id} label="Name threads automatically" checked={named} onChange={titles.save} />} />
      <SettingsRow {...model.row} title="Model for names"
        description="Also writes commit messages and pull requests. A small, fast model is enough. Threads of connected agents only get a name when you pick one here, because it reads the first message."
        control={id => <ModelChoice id={id} label="Model for names" models={api} value={settings.textGenerationModel} disabled={!named}
          defaultLabel="The thread's own model" defaultHint="Threads with API models" onChange={model.save} />} />
      <SettingsRow {...length.row} title="Longest name" control={id => <NumberField id={id} label="Longest name" value={settings.maxTitleLength} min={16} max={160} step={4} unit="characters" disabled={!named} onCommit={length.save} />} />
      <SettingsRow {...wishes.row} title="Instructions" stacked description="How you want names written."
        control={id => <TextArea id={id} label="Instructions" value={settings.titleInstructions} maxLength={2000} disabled={!named} rows={2}
          placeholder="Keep names to a few words. Lead with the main subject." onCommit={wishes.save} />} />
    </SettingsSection>

    <SettingsSection title="Answers">
      <SettingsRow {...streaming.row} title="Show answers" description={RESPONSE_STREAMING_OPTIONS.find(option => option.id === settings.responseStreaming)?.description}
        control={id => <Select id={id} label="Show answers" value={settings.responseStreaming} options={STREAMING} onChange={streaming.save} />} />
      <SettingsRow {...next.row} title="Suggest the next message" description="After an answer, the empty message box shows what you may want to write. Tab takes it over. Uses the model for names, and threads of connected agents only get suggestions when you picked one."
        control={id => <Switch id={id} label="Suggest the next message" checked={settings.suggestNext} onChange={next.save} />} />
      {!known && <SettingsRow title="Open threads at" description={app.openAt === 'question' ? 'What you asked last, with the start of its answer below. A thread that is working opens at its end.' : 'Where the last answer ends.'}
        onReset={app.openAt === 'end' ? undefined : () => updateAppSettings({ openAt: 'end' })}
        control={<Choice label="Open threads at" value={app.openAt} options={OPEN_AT} onChange={openAt => updateAppSettings({ openAt })} />} />}
    </SettingsSection>

    <SettingsSection title="Settling" description="A settled thread moves below the active ones in the sidebar. Writing in it brings it back.">
      <SettingsRow {...merged.row} title="When its pull requests are merged"
        control={id => <Switch id={id} label="When its pull requests are merged" checked={settings.autoSettleMerged} onChange={merged.save} />} />
      <SettingsRow {...(idle.row.onReset ? idle.row : days.row)} title="When nothing happened for a while"
        control={<span className="settings-pair">
          {settings.autoSettleInactive && <NumberField label="Days before a quiet thread settles" value={settings.autoSettleInactiveDays} min={1} max={365} unit={DAYS} onCommit={days.save} />}
          <Switch label="When nothing happened for a while" checked={settings.autoSettleInactive} onChange={idle.save} />
        </span>} />
      <SettingsRow {...keep.row} title="Keep threads with an open pull request" description="They stay in the list until the pull request is merged, or you settle them."
        control={id => <Switch id={id} label="Keep threads with an open pull request" checked={settings.keepThreadsWithPr} onChange={keep.save} />} />
    </SettingsSection>

    <SnoozeSettings />

    <SettingsSection title="Usage limits" description="When an account runs out while a thread is working. These apply to every project.">
      <SettingsRow title="Continue when the limit resets" description="Sends the message again by itself once the account has room."
        control={id => <Switch id={id} label="Continue when the limit resets" checked={state.resumeAfterUsageLimits} onChange={resumeAfterUsageLimits => { updateGlobalThreadSettings({ resumeAfterUsageLimits }); }} />} />
      <SettingsRow title="Snooze the thread until then" description="Hides it from the list while it waits."
        control={id => <Switch id={id} label="Snooze the thread until then" checked={state.snoozeUntilLimitsReset} onChange={snoozeUntilLimitsReset => { updateGlobalThreadSettings({ snoozeUntilLimitsReset }); }} />} />
    </SettingsSection>
  </SettingsPage>;
}
