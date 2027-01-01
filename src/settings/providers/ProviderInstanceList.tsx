import {
  computeAccountBadges,
  formatInstanceSubtitle,
  formatDriverLabel,
  formatProviderVersion,
  isInstanceEnabledForScope,
} from '../../lib/providerHub';
import type {
  ProviderHubConfig,
  ProviderInstanceConfig,
  ProviderInstanceStatus,
} from '../../lib/types';
import { ProviderIcon } from './ProviderIcon';

export function ProviderInstanceList({
  config,
  statuses,
  selectedInstanceId,
  scopeProjectId,
  busy,
  onSelect,
  onToggleEnabled,
}: {
  config: ProviderHubConfig;
  statuses: ProviderInstanceStatus[];
  selectedInstanceId: string | null;
  scopeProjectId: string | null;
  busy: boolean;
  onSelect: (instanceId: string) => void;
  onToggleEnabled: (instance: ProviderInstanceConfig, nextEnabled: boolean) => void;
}) {
  const badges = computeAccountBadges(
    config.instances.map(inst => ({
      id: inst.id,
      driver: inst.driver,
      name: inst.displayName.trim() || formatDriverLabel(inst.driver),
    })),
  );

  return (
    <div className="ph-instance-rail" role="listbox" aria-label="Provider instances">
      {config.instances.map(instance => {
        const status = statuses.find(s => s.instanceId === instance.id);
        const effectiveEnabled = isInstanceEnabledForScope(config, instance.id, scopeProjectId);
        const selected = selectedInstanceId === instance.id;
        const provider = formatDriverLabel(instance.driver);
        const subtitle = formatInstanceSubtitle(instance, status, effectiveEnabled);
        const isDefault = config.defaultInstanceId === instance.id;
        const label = instance.displayName.trim() || instance.driver;

        return (
          <div
            key={instance.id}
            role="option"
            aria-selected={selected}
            className={`ph-instance-item ${selected ? 'selected' : ''} ${effectiveEnabled ? '' : 'is-disabled'}`}
          >
            <button
              type="button"
              className="ph-instance-item-btn"
              aria-label={label + ' · ' + subtitle}
              title={label + ' · ' + subtitle}
              onClick={() => onSelect(instance.id)}
            >
              <ProviderIcon driver={instance.driver} size={18} badge={badges.get(instance.id)} />
              <span className="ph-instance-item-copy">
                <span className="ph-instance-item-top">
                  <span className="ph-instance-item-name">{label}</span>
                  {formatProviderVersion(status?.version) && <span className="ph-instance-version">{formatProviderVersion(status?.version)}</span>}
                  {isDefault && (
                    <span className="t3-pill active ph-instance-default-pill">Default</span>
                  )}
                </span>
                <span className="ph-instance-sub" data-state={!effectiveEnabled || !status ? 'off' : subtitle === 'Needs attention' ? 'bad' : status.installed && status.auth.status === 'authenticated' && !status.verification && !status.error ? 'good' : 'wait'}>{label !== provider && !subtitle.includes(provider) ? provider + ' · ' : ''}{subtitle}</span>
              </span>
            </button>

            <input
              type="checkbox"
              className="switch ph-instance-toggle"
              aria-label={`Enable ${label}`}
              checked={effectiveEnabled}
              disabled={busy || (!scopeProjectId && isDefault)}
              title={
                !scopeProjectId && isDefault
                  ? 'Default provider stays enabled'
                  : scopeProjectId
                    ? `Toggle ${label} for this project`
                    : `Enable ${label}`
              }
              onClick={e => e.stopPropagation()}
              onChange={e => onToggleEnabled(instance, e.target.checked)}
            />
          </div>
        );
      })}
    </div>
  );
}
