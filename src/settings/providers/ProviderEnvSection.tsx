import { Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import type {
  DriverDescriptor,
  ProviderEnvVar,
  ProviderInstanceConfig,
} from '../../lib/types';
import { SettingsDetailSection, SettingsFieldRow } from '../SettingsLayout';

/** Per-instance Environment editor with driver-declared secret hints (Vault-backed) + arbitrary env vars. */
export function ProviderEnvSection({
  instance,
  driver,
  disabled,
  onChangeEnv,
}: {
  instance: ProviderInstanceConfig;
  driver: DriverDescriptor | undefined;
  disabled: boolean;
  onChangeEnv: (nextEnv: ProviderEnvVar[]) => void;
}) {
  const envFields = driver?.envFields ?? [];
  const declaredNames = new Set(envFields.map(f => f.name));
  const customVars = instance.env.filter(v => !declaredNames.has(v.name));

  function upsertDeclared(name: string, value: string, sensitive: boolean) {
    const rest = instance.env.filter(v => v.name !== name);
    const prev = instance.env.find(v => v.name === name);
    if (!value && !prev?.hasValue) {
      onChangeEnv(rest);
      return;
    }
    onChangeEnv([
      ...rest,
      {
        name,
        value,
        sensitive,
        hasValue: Boolean(value) || Boolean(prev?.hasValue),
      },
    ]);
  }

  function clearDeclared(name: string) {
    onChangeEnv(instance.env.filter(v => v.name !== name));
  }

  function updateCustomAt(index: number, patch: Partial<ProviderEnvVar>) {
    const nextCustom = customVars.map((item, i) => (i === index ? { ...item, ...patch } : item));
    const declaredVars = instance.env.filter(v => declaredNames.has(v.name));
    onChangeEnv([...declaredVars, ...nextCustom]);
  }

  function addCustomVar() {
    onChangeEnv([
      ...instance.env,
      { name: '', value: '', sensitive: true, hasValue: false },
    ]);
  }

  function removeCustomAt(index: number) {
    const nextCustom = customVars.filter((_, i) => i !== index);
    const declaredVars = instance.env.filter(v => declaredNames.has(v.name));
    onChangeEnv([...declaredVars, ...nextCustom]);
  }

  return (
    <SettingsDetailSection
      title="Environment"
      description="Variables passed exclusively to this instance. Sensitive values are stored encrypted in LocalLM's Vault."
      action={
        <button
          type="button"
          className="secondary t3-compact-btn"
          disabled={disabled}
          onClick={addCustomVar}
        >
          <Plus size={12} />
          Add variable
        </button>
      }
    >
      {envFields.map(field => {
        const existing = instance.env.find(v => v.name === field.name);
        const inputId = `ph-env-${instance.id}-${field.name}`;
        return (
          <SettingsFieldRow
            key={field.name}
            htmlFor={inputId}
            label={field.label}
            description={`${field.name} · ${field.description}`}
            control={
              <>
                <input
                  id={inputId}
                  type={field.sensitive ? 'password' : 'text'}
                  className="ph-mono"
                  aria-label={`${instance.displayName} ${field.name}`}
                  placeholder={
                    field.sensitive && existing?.hasValue
                      ? 'Saved in vault · enter to replace'
                      : field.placeholder
                  }
                  value={existing?.value ?? ''}
                  disabled={disabled}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={e => upsertDeclared(field.name, e.target.value, field.sensitive)}
                />
                {existing?.hasValue && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Clear ${field.name}`}
                    title={`Clear ${field.name}`}
                    disabled={disabled}
                    onClick={() => clearDeclared(field.name)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </>
            }
          />
        );
      })}

      {customVars.length > 0 && (
        <div className="ph-env-list" role="list" aria-label="Custom environment variables">
          {customVars.map((item, idx) => (
            <div key={idx} className="ph-env-row" role="listitem">
              <input
                type="text"
                aria-label={`Environment variable ${idx + 1} name`}
                placeholder="VARIABLE_NAME"
                value={item.name}
                disabled={disabled}
                spellCheck={false}
                onChange={e => updateCustomAt(idx, { name: e.target.value })}
              />
              <input
                type={item.sensitive ? 'password' : 'text'}
                aria-label={`Environment variable ${idx + 1} value`}
                placeholder={
                  item.sensitive && item.hasValue ? 'Saved in vault · enter to replace' : 'Value'
                }
                value={item.value}
                disabled={disabled}
                spellCheck={false}
                onChange={e =>
                  updateCustomAt(idx, {
                    value: e.target.value,
                    hasValue: Boolean(e.target.value) || item.hasValue,
                  })
                }
              />
              <div className="ph-env-row-actions">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={item.sensitive ? 'Mark as plain variable' : 'Mark as secret variable'}
                  title={item.sensitive ? 'Stored encrypted in Vault' : 'Stored as plain text'}
                  disabled={disabled}
                  onClick={() => updateCustomAt(idx, { sensitive: !item.sensitive })}
                >
                  {item.sensitive ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove variable ${item.name || idx + 1}`}
                  disabled={disabled}
                  onClick={() => removeCustomAt(idx)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </SettingsDetailSection>
  );
}
