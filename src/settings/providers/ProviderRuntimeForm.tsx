import { OptionSelect } from '../../components/ui/OptionSelect';
import { getDriverModeOptions, resolveEffectiveModeId } from '../../lib/agentModes';
import type {
  DriverDescriptor,
  HarnessApprovalMode,
  ProviderInstanceConfig,
} from '../../lib/types';
import { SettingsDetailSection, SettingsFieldRow } from '../SettingsLayout';

function readFieldValue(instance: ProviderInstanceConfig, key: string, launchArgsText: string): string {
  switch (key) {
    case 'binaryPath':
      return instance.binaryPath;
    case 'homePath':
      return instance.homePath;
    case 'shadowHomePath':
      return instance.shadowHomePath;
    case 'launchArgs':
      return launchArgsText;
    default:
      return '';
  }
}

/** Schema-driven Runtime configuration section generated directly from backend DriverDescriptor.fields. */
export function ProviderRuntimeForm({
  instance,
  driver,
  supportedModes,
  resolvedPath,
  launchArgsText,
  disabled,
  onChangeField,
  onChangeLaunchArgsText,
  onChangeApprovalMode,
}: {
  instance: ProviderInstanceConfig;
  driver: DriverDescriptor | undefined;
  supportedModes?: string[];
  resolvedPath: string | null | undefined;
  launchArgsText: string;
  disabled: boolean;
  onChangeField: (key: 'binaryPath' | 'homePath' | 'shadowHomePath', value: string) => void;
  onChangeLaunchArgsText: (value: string) => void;
  onChangeApprovalMode: (mode: HarnessApprovalMode) => void;
}) {
  const modeOptions = getDriverModeOptions(instance.driver, supportedModes);
  const selectedModeId = resolveEffectiveModeId(instance.approvalMode, modeOptions);
  const selectedMode = modeOptions.find(opt => opt.id === selectedModeId);
  const fields = driver?.runtimeFields ?? [
    {
      key: 'binaryPath',
      label: 'Binary path',
      description: 'Path to the provider binary used by this instance.',
      placeholder: driver?.defaultBinary || '',
      control: 'path',
      options: [],
    },
    {
      key: 'launchArgs',
      label: 'Launch arguments',
      description: 'Additional CLI arguments passed on session start.',
      placeholder: 'Optional',
      control: 'args',
      options: [],
    },
  ];

  return (
    <SettingsDetailSection title="Runtime">
      {fields.map(field => {
        const inputId = `ph-${instance.id}-${field.key}`;
        const value = readFieldValue(instance, field.key, launchArgsText);
        const isMono = field.control === 'path' || field.control === 'args';
        return (
          <SettingsFieldRow
            key={field.key}
            htmlFor={inputId}
            label={field.label}
            description={field.description}
            control={
              <input
                id={inputId}
                type="text"
                className={isMono ? 'ph-mono' : undefined}
                aria-label={`${instance.displayName} ${field.label}`}
                placeholder={field.placeholder}
                value={value}
                disabled={disabled}
                spellCheck={false}
                autoComplete="off"
                onChange={e => {
                  if (field.key === 'launchArgs') {
                    onChangeLaunchArgsText(e.target.value);
                  } else if (
                    field.key === 'binaryPath' ||
                    field.key === 'homePath' ||
                    field.key === 'shadowHomePath'
                  ) {
                    onChangeField(field.key, e.target.value);
                  }
                }}
              />
            }
          />
        );
      })}

      <SettingsFieldRow
        htmlFor={`ph-${instance.id}-approval`}
        label="Approval & sandbox"
        description={
          selectedMode?.desc ??
          'Permission policy passed to this provider on session start.'
        }
        control={
          <OptionSelect
            id={`ph-${instance.id}-approval`}
            label={`${instance.displayName} approval mode`}
            value={selectedModeId}
            disabled={disabled}
            onChange={mode => onChangeApprovalMode(mode as HarnessApprovalMode)}
          >
            {modeOptions.map(opt => (
              <option key={opt.id} value={opt.id}>
                {`${opt.label} (${opt.badge})`}
              </option>
            ))}
          </OptionSelect>
        }
      />

      {resolvedPath && (
        <div className="t3-inline-meta">
          <span>
            Resolved binary: <code className="t3-inline-code">{resolvedPath}</code>
          </span>
        </div>
      )}
    </SettingsDetailSection>
  );
}
