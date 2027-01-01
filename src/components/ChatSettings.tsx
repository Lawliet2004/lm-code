import { updateAppSettings, useAppSettings } from '../lib/appSettings';
import { useState } from 'react';
import { errorMessage } from '../lib/api';
import { DEFAULT_CHAT_SETTINGS, updateChatSettings, useChatSettings, type ChatSettingsState } from '../lib/chatSettings';
import { shortcutLabel } from '../lib/keybindings';
import type { Preferences } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { PresentationDefaults } from './PresentationDefaults';
import { Choice, NumberField, Switch, TextArea } from './ui/Fields';
import { Select } from './ui/Select';

const FOLLOW_UPS = [
  { value: 'steer', label: 'Send right away', title: 'It joins the running response, or stops it where that is not possible' },
  { value: 'queue', label: 'Wait in line', title: 'It is sent when the response is done' },
] as const;
const TOOL_CALLS = [
  { value: 'all', label: 'Show every step', hint: 'Commands, edits and searches as they happen' },
  { value: 'hideSuccessful', label: 'Only what failed', hint: 'Steps that worked are left out' },
  { value: 'zen', label: 'Only the answers', hint: 'Questions, approvals and errors still show' },
] as const;
const ANNOUNCEMENTS = [
  { value: 'status', label: 'Status', hint: 'When a response starts, needs you and ends' },
  { value: 'messages', label: 'Status and messages', hint: 'Also what is written before the last message' },
  { value: 'everything', label: 'Everything', hint: 'Also each step' },
] as const;
const REASONING = [
  { value: 'auto', label: 'Automatic', hint: 'What the model does by itself' },
  { value: 'quick', label: 'Quick', hint: 'Less thinking, faster answers' },
  { value: 'think', label: 'Thorough', hint: 'More thinking where the model can' },
] as const;
const MODEL_DEFAULTS = { reasoningMode: 'auto', temperature: 1, topP: 0.95 } as const;

export function ChatSettings({ preferences, busy, nativeAvailable, onSave }: {
  preferences: Preferences; busy: boolean; nativeAvailable: boolean; onSave: (preferences: Preferences) => Promise<void>;
}) {
  const chat = useChatSettings(), app = useAppSettings();
  const [error, setError] = useState('');
  const locked = busy || !nativeAvailable;
  function reset<K extends keyof ChatSettingsState>(key: K) {
    return chat[key] !== DEFAULT_CHAT_SETTINGS[key] ? () => { updateChatSettings({ [key]: DEFAULT_CHAT_SETTINGS[key] }); } : undefined;
  }
  const save = (patch: Partial<Preferences>) => { setError(''); void onSave({ ...preferences, ...patch }).catch(e => setError(errorMessage(e))); };
  function model<K extends keyof typeof MODEL_DEFAULTS>(key: K) {
    return !locked && (preferences[key] ?? MODEL_DEFAULTS[key]) !== MODEL_DEFAULTS[key] ? () => save({ [key]: MODEL_DEFAULTS[key] }) : undefined;
  }
  return <SettingsPage title="Chat" description="Writing messages, and what a thread shows you.">
    <SettingsSection title="Composer">
      <SettingsRow title="Rich text composer" description="Shows Markdown formatting while you type." onReset={reset('richTextComposer')}
        control={id => <Switch id={id} label="Rich text composer" checked={chat.richTextComposer} onChange={richTextComposer => { updateChatSettings({ richTextComposer }); }} />} />
      <SettingsRow title="Send with" description={chat.sendShortcut === 'enter' ? `${shortcutLabel('shift+enter')} makes a new line.` : 'Enter makes a new line.'} onReset={reset('sendShortcut')}
        control={<Choice label="Send with" value={chat.sendShortcut} options={[{ value: 'enter', label: 'Enter' }, { value: 'modEnter', label: shortcutLabel('mod+enter') }]}
          onChange={sendShortcut => { updateChatSettings({ sendShortcut }); }} />} />
      <SettingsRow title="Messages while it works" description={<>{shortcutLabel('mod+enter')} does the other one for a single message.</>} onReset={reset('followUpBehavior')}
        control={<Choice label="Messages while it works" value={chat.followUpBehavior} options={FOLLOW_UPS} onChange={followUpBehavior => { updateChatSettings({ followUpBehavior }); }} />} />
      <SettingsRow title="Skills in the / menu" description="They always show when you type $." onReset={reset('showSkillsInSlashMenu')}
        control={id => <Switch id={id} label="Skills in the / menu" checked={chat.showSkillsInSlashMenu} onChange={showSkillsInSlashMenu => { updateChatSettings({ showSkillsInSlashMenu }); }} />} />
      <SettingsRow title="Make large pictures smaller" description="Pictures over 2048 pixels are scaled down when you attach them. Models do not see more, and sending is faster." onReset={app.shrinkPictures ? undefined : () => updateAppSettings({ shrinkPictures: true })}
        control={id => <Switch id={id} label="Make large pictures smaller" checked={app.shrinkPictures} onChange={shrinkPictures => updateAppSettings({ shrinkPictures })} />} />
    </SettingsSection>

    <SettingsSection title="In the thread">
      <SettingsRow title="Tool calls" description="What you see of the work behind an answer." onReset={reset('toolCallsInChat')}
        control={id => <Select id={id} label="Tool calls" value={chat.toolCallsInChat} options={TOOL_CALLS} onChange={toolCallsInChat => { updateChatSettings({ toolCallsInChat }); }} />} />
      <SettingsRow title="Open files in" description={app.filesIn === 'panel' ? 'Files named in an answer open beside the thread, at the line it names.' : 'Uses your first editor, or the panel when none is found. The line is not passed on.'} onReset={app.filesIn === 'panel' ? undefined : () => updateAppSettings({ filesIn: 'panel' })}
        control={<Choice label="Open files in" value={app.filesIn} options={[{ value: 'panel', label: 'LM Code' }, { value: 'editor', label: 'Your editor' }]} onChange={filesIn => updateAppSettings({ filesIn })} />} />
      <PresentationDefaults />
    </SettingsSection>

    <SettingsSection title="Screen readers">
      <SettingsRow title="Announcements" description="What is read out from the open thread." onReset={reset('screenReaderAnnouncements')}
        control={id => <Select id={id} label="Announcements" value={chat.screenReaderAnnouncements} options={ANNOUNCEMENTS} onChange={screenReaderAnnouncements => { updateChatSettings({ screenReaderAnnouncements }); }} />} />
      <SettingsRow title="Thread status in the window title" description="Starts the title with the status and name of the thread, so it is read first when you switch windows. Taskbars and shared screens show it too." onReset={reset('screenReaderWindowTitle')}
        control={id => <Switch id={id} label="Thread status in the window title" checked={chat.screenReaderWindowTitle} onChange={screenReaderWindowTitle => { updateChatSettings({ screenReaderWindowTitle }); }} />} />
    </SettingsSection>

    <SettingsSection title="API models" description="For threads that use an API provider. How long an answer may get is set with each model, under API providers.">
      {error && <p className="settings-section-error" role="alert">{error}</p>}
      <SettingsRow title="Reasoning" onReset={model('reasoningMode')}
        control={id => <Select id={id} label="Reasoning" value={preferences.reasoningMode ?? 'auto'} options={REASONING} disabled={locked} onChange={reasoningMode => save({ reasoningMode })} />} />
      <SettingsRow title="Temperature" description="Lower is more predictable, higher more varied." onReset={model('temperature')}
        control={id => <NumberField id={id} label="Temperature" value={preferences.temperature} min={0} max={2} step={0.1} decimals={2} disabled={locked} onCommit={temperature => save({ temperature })} />} />
      <SettingsRow title="Top-P" description="How much of the likely wording is considered. Change this or the temperature, not both." onReset={model('topP')}
        control={id => <NumberField id={id} label="Top-P" value={preferences.topP} min={0.05} max={1} step={0.05} decimals={2} disabled={locked} onCommit={topP => save({ topP })} />} />
      <SettingsRow title="Instructions for every thread" stacked description="Sent before each conversation with an API model. Projects can add theirs in AGENTS.md."
        control={id => <TextArea id={id} label="Instructions for every thread" value={preferences.systemPrompt} rows={4} disabled={locked} placeholder="Answer briefly. Use British spelling." onCommit={systemPrompt => save({ systemPrompt })} />} />
    </SettingsSection>
  </SettingsPage>;
}
