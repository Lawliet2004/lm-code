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
  RuntimeConfig,
  ToolSelection,
  VoiceStateSnapshot,
} from '../lib/types';
import type { AppearancePreferences, ResolvedTheme } from '../lib/appearance';
import { GeneralSettings } from '../components/GeneralSettings';
import { VoiceAgentSettings } from '../components/VoiceAgentSettings';
import { KnowledgeWorkspace } from '../knowledge/KnowledgeWorkspace';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { ToolsSettings } from '../components/ToolControls';
import { Providers } from '../components/Providers';
import { Models } from '../components/Models';
import { SecuritySettings } from '../components/SecuritySettings';
import { GitSettings } from '../components/GitSettings';
import { WeatherSettings } from '../components/WeatherSettings';
import { Execution } from '../components/Execution';
import { HooksSettings } from '../components/HooksSettings';
import { DevelopmentSettings } from '../components/DevelopmentSettings';
import { LanguageServerSettings } from '../components/LanguageServerSettings';
import { NativeExecutionSettings } from '../components/NativeExecutionSettings';
import { AutomationSettings } from '../components/AutomationSettings';
import { Connectors } from '../components/Connectors';
import { PermissionRulesSettings } from '../components/PermissionRulesSettings';
import { PluginSettings } from '../components/PluginSettings';
import { Skills } from '../components/Skills';
import { ProviderSettingsPanel } from './providers';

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
  runningConversations: string[];
  data: Bootstrap;
  modelSelection: ModelSelection;
  requestedModel?: string;
  onRequestedModelHandled: () => void;
  onRefreshBootstrap: () => Promise<void>;
  onLoadModel: () => void;
  onUnloadModel: () => void;
  onSaveModelSelection: (selection: ModelSelection) => Promise<void>;
  onSavePreferredModel: (selection: ModelSelection) => Promise<void>;
  onSetDefaultProvider: (
    instanceId: string,
    options?: { modelId?: string; preferredModel?: ModelSelection; applyToDraft?: boolean },
  ) => Promise<void>;
  onSaveConfig: (config: RuntimeConfig) => Promise<void>;
  onSavePreferences: (preferences: Preferences) => Promise<void>;
  onOpenGitReview: () => void;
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
  globalBusy,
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
  runningConversations,
  data,
  requestedModel,
  onRequestedModelHandled,
  onRefreshBootstrap,
  onLoadModel,
  onUnloadModel,
  onSaveModelSelection,
  onSavePreferredModel,
  onSetDefaultProvider,
  onSaveConfig,
  onSavePreferences,
  onOpenGitReview,
}: SettingsRouterProps) {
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
      runtimeModelPath={data.runtime.modelPath}
      onSetDefaultProvider={onSetDefaultProvider}
      onChooseWorkspace={onChooseWorkspace}
      onPage={navigate}
    />
  );

  switch (page) {
    case 'general':
      return renderGeneral();
    case 'voice-agent':
      return (
        <VoiceAgentSettings
          voiceState={voiceState}
          externalHarnesses={externalHarnesses}
          onOpenHarnesses={() => navigate('harnesses')}
        />
      );
    case 'harnesses':
      return (
        <ProviderSettingsPanel
          initialAccountId={initialAccountId}
          projects={projects}
          activeProjectId={activeProjectId}
          hub={providerHub}
          providers={data.providers}
          preferredModel={data.preferredModel}
          runtimeModelPath={data.runtime.modelPath}
          onSavePreferredModel={onSavePreferredModel}
          onOpenVoice={() => navigate('voice-agent')}
          onOpenApiProviders={() => navigate('api-providers')}
          onOpenModels={() => navigate('models')}
        />
      );
    case 'api-providers':
      return (
        <div className="settings-page models-page">
          <div className="page-heading">
            <h1>API providers</h1>
            <p>Use your own keys with LM Code’s built-in tools and permission settings. Pick a default model for new chats.</p>
          </div>
          <Providers providers={data.providers} selection={data.preferredModel}
            busy={busy} onSaveSelection={onSavePreferredModel} onRefresh={onRefreshBootstrap} selectionLabel="Default" actionLabel="Set as default" />
        </div>
      );
    case 'knowledge':
      return (
        <KnowledgeWorkspace
          conversationId={activeConversationId}
          onStartInChat={onStartInChat}
        />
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
    case 'models':
    case 'inference':
    case 'diagnostics':
      return (
        <Models
          runningConversations={runningConversations}
          key={page}
          initialTab={
            page === 'inference'
              ? 'generation'
              : page === 'diagnostics'
                ? 'diagnostics'
                : 'library'
          }
          onRefresh={onRefreshBootstrap}
          requestedModel={requestedModel}
          onRequestedModelHandled={onRequestedModelHandled}
          config={data.config}
          preferences={data.preferences}
          runtime={data.runtime}
          busy={!nativeAvailable || globalBusy}
          onLoad={onLoadModel}
          onUnload={onUnloadModel}
          onSaveSelection={onSaveModelSelection}
          onSaveConfig={onSaveConfig}
          onSavePreferences={onSavePreferences}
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
    case 'git':
      return <GitSettings root={activeProjectPath} onOpenReview={onOpenGitReview} />;
    case 'weather':
      return <WeatherSettings />;
    case 'web-search':
      return <Execution key={page} section="web-search" />;
    case 'execution':
      return <Execution key={page} />;
    case 'hooks':
      return <HooksSettings />;
    case 'development-tools':
      return <DevelopmentSettings />;
    case 'language-servers':
      return <LanguageServerSettings root={activeProjectPath} />;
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
    case 'computer-use':
      return <AutomationSettings key={page} mode="computer" />;
    case 'connectors':
      return <Connectors />;
    case 'permission-rules':
      return <PermissionRulesSettings />;
    case 'plugins':
      return <PluginSettings />;
    case 'skills':
      return <Skills />;
    default:
      return renderGeneral();
  }
}
