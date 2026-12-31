import type { DeleteChats } from '../lib/removeProject';
import { lazy, useEffect, useState } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { Page } from '../components/Sidebar';
import type {
  AccessMode,
  Bootstrap,
  HarnessDetectionStatus,
  HarnessKind,
  ModelSelection,
  Preferences,
  Project,
  ToolSelection,
  VoiceStateSnapshot,
} from '../lib/types';
import type { AppearancePreferences, ResolvedTheme } from '../lib/appearance';
import { GeneralSettings } from '../components/GeneralSettings';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { ProviderSettingsPanel } from './providers';
import { Section } from '../components/Section';
import { getSettingsNavItem } from './registry';
import { ManagedNotice } from '../enterprise/ManagedNotice';

const OrganizationSettings = lazy(() => import('../enterprise/settings'));
const StorageSettings = lazy(() => import('../components/StorageSettings'));
const UsageSettings = lazy(() => import('../components/UsageSettings').then(m => ({ default: m.UsageSettings })));
const GitHubSettings = lazy(() => import('../components/GitHubSettings').then(m => ({ default: m.GitHubSettings })));
const KnowledgeWorkspace = lazy(() => import('../knowledge/KnowledgeWorkspace').then(m => ({ default: m.KnowledgeWorkspace })));
const ToolsSettings = lazy(() => import('../components/ToolsSettings').then(m => ({ default: m.ToolsSettings })));
const Providers = lazy(() => import('../components/Providers').then(m => ({ default: m.Providers })));
const SecuritySettings = lazy(() => import('../components/SecuritySettings').then(m => ({ default: m.SecuritySettings })));
const GitSettings = lazy(() => import('../components/GitSettings').then(m => ({ default: m.GitSettings })));
const WorktreesSettings = lazy(() => import('../components/WorktreesSettings').then(m => ({ default: m.WorktreesSettings })));
const AboutSettings = lazy(() => import('../components/WorkspaceFeatureSettings').then(m => ({ default: m.AboutSettings })));
const ArchiveSettings = lazy(() => import('../components/ArchiveSettings').then(m => ({ default: m.ArchiveSettings })));
const DiagnosticsSettings = lazy(() => import('../components/WorkspaceFeatureSettings').then(m => ({ default: m.DiagnosticsSettings })));
const KeybindingsSettings = lazy(() => import('../components/WorkspaceFeatureSettings').then(m => ({ default: m.KeybindingsSettings })));
const MaintenanceSettings = lazy(() => import('../components/WorkspaceFeatureSettings').then(m => ({ default: m.MaintenanceSettings })));
const ProjectsSettings = lazy(() => import('../components/ProjectsSettings').then(m => ({ default: m.ProjectsSettings })));
const ThreadsSettings = lazy(() => import('../components/ThreadsSettings').then(m => ({ default: m.ThreadsSettings })));
const SnapshotsSettings = lazy(() => import('../components/WorkspaceFeatureSettings').then(m => ({ default: m.SnapshotsSettings })));
const ChatSettings = lazy(() => import('../components/ChatSettings').then(m => ({ default: m.ChatSettings })));
const Execution = lazy(() => import('../components/Execution').then(m => ({ default: m.Execution })));
const HooksSettings = lazy(() => import('../components/HooksSettings').then(m => ({ default: m.HooksSettings })));
const NativeExecutionSettings = lazy(() => import('../components/NativeExecutionSettings').then(m => ({ default: m.NativeExecutionSettings })));
const AutomationSettings = lazy(() => import('../components/AutomationSettings').then(m => ({ default: m.AutomationSettings })));
const ScheduledTasksSettings = lazy(() => import('../components/ScheduledTasksSettings').then(m => ({ default: m.ScheduledTasksSettings })));
const Connectors = lazy(() => import('../components/Connectors').then(m => ({ default: m.Connectors })));
const PermissionRulesSettings = lazy(() => import('../components/PermissionRulesSettings').then(m => ({ default: m.PermissionRulesSettings })));
const PluginsPage = lazy(() => import('../components/PluginsPage').then(m => ({ default: m.PluginsPage })));
const Skills = lazy(() => import('../components/Skills').then(m => ({ default: m.Skills })));
const VoiceAgentSettings = lazy(() => import('../components/VoiceAgentSettings').then(m => ({ default: m.VoiceAgentSettings })));

export interface SettingsRouterProps {
  page: Page;
  navigate: (page: Page) => void;
  accessMode: AccessMode;
  onAccessMode: (mode: AccessMode) => void;
  selectedConnectors: string[];
  selectedTools: ToolSelection[];
  onChangeTools: (sources: string[], tools: ToolSelection[], mode?: AccessMode) => void;
  preset: string;
  onChangePreset: (preset: string) => void;
  busy: boolean;
  globalBusy: boolean;
  loading: boolean;
  savingTools: boolean;
  nativeAvailable: boolean;
  projects: Project[];
  initialAccountId?: string;
  activeProjectId: string | null;
  activeProjectPath?: string;
  activeConversationId: string | null;
  activeConversationTitle?: string;
  modelLabel: string;
  activeHarness: HarnessKind;
  externalHarnesses: HarnessDetectionStatus[];
  voiceState: VoiceStateSnapshot | null;
  providerHub: ProviderHub;
  onStartInChat: (prompt: string) => void;
  appearancePreferences: AppearancePreferences;
  theme: ResolvedTheme;
  onAppearanceChange: (patch: Partial<AppearancePreferences>) => void;
  onAppearanceReset: () => void;
  appearanceSaveError: string;
  onChooseWorkspace: (path: string) => Promise<string>;
  /** Start a new thread in this folder, leaving the current one where it is. */
  onOpenWorktree: (path: string) => Promise<void>;
  runningConversations: string[];
  data: Bootstrap;
  modelSelection: ModelSelection;
  requestedModel?: string;
  onRequestedModelHandled: () => void;
  onRefreshBootstrap: () => Promise<void>;
  onSaveModelSelection: (selection: ModelSelection) => Promise<void>;
  onSavePreferredModel: (selection: ModelSelection) => Promise<void>;
  onSetDefaultProvider: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection; applyToDraft?: boolean },
  ) => Promise<void>;
  onSavePreferences: (preferences: Preferences) => Promise<void>;
  onOpenGitReview: () => void;
  workspaceIndex?: import('../lib/types').WorkspaceIndex;
  onWorkspaceChange?: (index: import('../lib/types').WorkspaceIndex) => void;
  sessionRuns?: Record<string, import('../hooks/useSessionRuns').SessionRun>;
  onOpenRun?: (id: string) => void;
  onUnarchiveConversation?: (conversationId: string) => Promise<void>;
  onTrashConversation?: (conversationId: string) => Promise<void>;
  onDeleteConversations?: DeleteChats;
}

/** Modular router for all Settings modal views. */
export function SettingsRouter({
  page,
  navigate,
  accessMode,
  onAccessMode,
  selectedConnectors,
  selectedTools,
  onChangeTools,
  preset,
  onChangePreset,
  busy,
  loading,
  savingTools,
  nativeAvailable,
  projects,
  activeProjectId,
  initialAccountId,
  activeProjectPath,
  activeConversationId,
  activeConversationTitle,
  modelLabel,
  activeHarness,
  externalHarnesses,
  voiceState,
  providerHub,
  onStartInChat,
  appearancePreferences,
  theme,
  onAppearanceChange,
  onAppearanceReset,
  appearanceSaveError,
  onChooseWorkspace,
  onOpenWorktree,
  runningConversations,
  data,
  onRefreshBootstrap,
  onSavePreferredModel,
  onSetDefaultProvider,
  onSavePreferences,
  onOpenGitReview,
  workspaceIndex,
  onWorkspaceChange,
  onUnarchiveConversation, sessionRuns, onOpenRun,
  onTrashConversation, onDeleteConversations,
}: SettingsRouterProps) {
  // The Projects page can open the Git pages for a folder other than the active one.
  const [pickedRoot, setPickedRoot] = useState<string>();
  const gitPage = page === 'git' || page === 'issues' || page === 'pull-requests' || page === 'worktrees';
  useEffect(() => { if (!gitPage) setPickedRoot(undefined); }, [gitPage]);
  const gitRoot = pickedRoot ?? activeProjectPath;
  const renderGeneral = () => (
    <GeneralSettings
      accessMode={accessMode}
      onAccessMode={onAccessMode}
      busy={busy}
      nativeAvailable={nativeAvailable}
      projectPath={activeProjectPath}
      modelLabel={modelLabel}
      scopeLabel={activeConversationTitle}
      activeHarness={activeHarness}
      externalHarnesses={externalHarnesses}
      providerHub={providerHub}
      providers={data.providers}
      preferredModel={data.preferredModel}
      onSetDefaultProvider={onSetDefaultProvider}
      onChooseWorkspace={onChooseWorkspace}
      onPage={navigate}
    />
  );

  const content = (() => {
    switch (page) {
    case 'general':
      return renderGeneral();
    case 'harnesses':
      return (
        <ProviderSettingsPanel
          initialAccountId={initialAccountId}
          projects={projects}
          activeProjectId={activeProjectId}
          hub={providerHub}
          providers={data.providers}
          preferredModel={data.preferredModel}
          onSavePreferredModel={onSavePreferredModel}
          onOpenApiProviders={() => navigate('api-providers')}
        />
      );
    case 'threads':
      return (
        <ThreadsSettings
          projects={projects}
          activeProjectId={activeProjectId}
          activeProjectPath={activeProjectPath}
          accessMode={accessMode}
          providerHub={providerHub}
          providers={data.providers}
          preferredModel={data.preferredModel}
        />
      );
    case 'voice-agent':
      return (
        <VoiceAgentSettings
          nativeAvailable={nativeAvailable}
          providerHub={providerHub}
          voiceState={voiceState}
        />
      );
    case 'scheduled-tasks':
      return (
        <ScheduledTasksSettings
          projects={projects}
          activeProjectId={activeProjectId}
          activeProjectPath={activeProjectPath}
          nativeAvailable={nativeAvailable}
          providerHub={providerHub}
          providers={data.providers}
          preferredModel={data.preferredModel}
          onOpenRun={onOpenRun}
          onStartInChat={onStartInChat}
        />
      );
    case 'api-providers':
      return (
        <div className="settings-page models-page">
          <div className="page-heading">
            <h1>API providers</h1>
            <p>Use your own keys with LM Code’s built-in tools and permission settings. Pick a default model for new threads.</p>
          </div>
          <Providers providers={data.providers} selection={data.preferredModel}
            busy={busy} onSaveSelection={onSavePreferredModel} onRefresh={onRefreshBootstrap} selectionLabel="Default" actionLabel="Set as default" />
        </div>
      );
    case 'knowledge':
      return (
        <KnowledgeWorkspace onStartInChat={onStartInChat} />
      );
    case 'appearance':
      return (
        <AppearanceSettings
          preferences={appearancePreferences}
          theme={theme}
          onChange={onAppearanceChange}
          onReset={onAppearanceReset}
          saveError={appearanceSaveError}
        />
      );
    case 'tools':
      return (
        <ToolsSettings
          onChooseWorkspace={onChooseWorkspace}
          accessMode={accessMode}
          onAccessModeChange={onAccessMode}
          preset={preset}
          onPresetChange={onChangePreset}
          selectedTools={selectedTools}
          onToolsChange={tools => onChangeTools(selectedConnectors, tools)}
          selected={selectedConnectors}
          onChange={sources => onChangeTools(sources, selectedTools)}
          scopeLabel={activeConversationTitle}
          onBack={() => navigate('chat')}
          busy={busy}
          loading={loading}
          saving={savingTools}
          onNavigate={navigate}
        />
      );
    case 'inference':
      return (
        <ChatSettings
          preferences={data.preferences}
          busy={busy}
          nativeAvailable={nativeAvailable}
          onSave={onSavePreferences}
        />
      );
    case 'diagnostics':
      return (
        <DiagnosticsSettings sessionRuns={sessionRuns} onOpenRun={onOpenRun}
          data={data}
          providerHub={providerHub}
          activeProjectPath={activeProjectPath}
          runningCount={runningConversations.length}
          onRefresh={onRefreshBootstrap}
          onNavigate={navigate}
        />
      );
    case 'security':
      return (
        <SecuritySettings
          accessMode={accessMode}
          onAccessMode={onAccessMode}
          busy={busy}
          scope={activeConversationTitle}
        />
      );
    case 'usage':
      return <UsageSettings providers={data.providers} hub={providerHub} />;
    case 'issues':
    case 'pull-requests':
      return <GitHubSettings conversation={activeConversationId} key={page} pulls={page === 'pull-requests'} root={gitRoot} chatRoot={activeProjectPath} projects={projects} onStartInChat={onStartInChat} onOpenAccounts={() => navigate('git')} />;
    case 'git':
      return (
        <GitSettings
          root={gitRoot}
          onOpenReview={gitRoot === activeProjectPath ? onOpenGitReview : undefined}
          onOpenWorktrees={() => navigate('worktrees')}
          onOpenPulls={() => navigate('pull-requests')}
          onOpenIssues={() => navigate('issues')}
        />
      );
    case 'worktrees':
      return <WorktreesSettings projects={projects} root={gitRoot} onOpen={onOpenWorktree} />;
    case 'snapshots':
      return (
        <SnapshotsSettings
          conversationId={activeConversationId}
          conversationTitle={activeConversationTitle}
        />
      );
    case 'keybindings':
      return <KeybindingsSettings />;
    case 'projects':
      return (
        <ProjectsSettings
          projects={projects}
          activeProjectId={activeProjectId}
          activeProjectPath={activeProjectPath}
          workspaceIndex={workspaceIndex}
          onWorkspaceChange={onWorkspaceChange}
          onDeleteConversations={onDeleteConversations}
          onChooseWorkspace={onChooseWorkspace}
          onOpenGit={(target, root) => { setPickedRoot(root); navigate(target); }}
          providerHub={providerHub}
          providers={data.providers}
          preferredModel={data.preferredModel}
        />
      );
    case 'storage':
      return <StorageSettings />;
    case 'maintenance':
      return (
        <MaintenanceSettings
          onResetAppearance={onAppearanceReset}
          onNavigate={navigate}
          onRefreshBootstrap={onRefreshBootstrap}
        />
      );
    case 'about':
      return <AboutSettings />;
    case 'archive':
      return (
        <ArchiveSettings
          conversations={data.conversations}
          workspaceIndex={workspaceIndex}
          onUnarchive={onUnarchiveConversation}
          onWorkspaceChange={onWorkspaceChange}
          onTrash={onTrashConversation}
          onDelete={onDeleteConversations}
        />
      );
    case 'execution':
      return <Execution key={page} />;
    case 'hooks':
      return <HooksSettings />;
    case 'bash':
    case 'python':
      return <NativeExecutionSettings key={page} kind={page} />;
    case 'browser-use':
      return (
        <AutomationSettings
          key={page}
          mode="browser"
          onConfigureExecution={() => navigate('execution')}
        />
      );
    case 'connectors':
      return <Connectors />;
    case 'permission-rules':
      return <PermissionRulesSettings />;
    case 'plugins':
      return (
        <PluginsPage
          selectedConnectors={selectedConnectors}
          onSelectConnectors={ids => onChangeTools(ids, selectedTools)}
          busy={busy || savingTools}
          directory={activeProjectPath}
          onNavigate={navigate}
          onStartInChat={onStartInChat}
        />
      );
    case 'skills':
      return <Skills />;
    case 'organization':
    case 'org-members':
    case 'org-policies':
    case 'org-ai':
    case 'org-tools':
    case 'org-devices':
    case 'org-sync':
    case 'org-security':
    case 'org-shared':
      return <OrganizationSettings page={page} navigate={navigate} projectPath={activeProjectPath} onStartInChat={onStartInChat} />;
    default:
      return renderGeneral();
    }
  })();

  return <Section key={page} name={getSettingsNavItem(page)?.label ?? 'Settings'}><ManagedNotice page={page} />{content}</Section>;
}
