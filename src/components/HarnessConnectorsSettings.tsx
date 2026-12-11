import type { ExternalHarnessConfig, HarnessDetectionStatus, Project } from '../lib/types';
import { ProviderSettingsPanel } from '../settings/providers';

/**
 * Compatibility facade preserving direct imports of `HarnessConnectorsSettings`.
 * Delegates 100% to the modular T3 Code-style `ProviderSettingsPanel`.
 */
export function HarnessConnectorsSettings({
  projects,
  activeProjectId,
  onChanged,
  onOpenVoice,
  onOpenModels,
}: {
  projects?: Project[];
  activeProjectId?: string | null;
  onChanged?: (config: ExternalHarnessConfig, statuses: HarnessDetectionStatus[]) => void;
  onOpenVoice?: () => void;
  onOpenModels?: () => void;
}) {
  return (
    <ProviderSettingsPanel
      projects={projects}
      activeProjectId={activeProjectId}
      onChanged={onChanged}
      onOpenVoice={onOpenVoice}
      onOpenModels={onOpenModels}
    />
  );
}
