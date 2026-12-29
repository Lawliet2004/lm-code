import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type {
  CreateProviderInstanceInput,
  DriverDescriptor,
  ProviderDriverKind,
} from '../../lib/types';
import { formatDriverLabel } from '../../lib/providerHub';
import { ProviderIcon } from './ProviderIcon';

export function AddProviderModal({
  drivers,
  busy,
  onClose,
  onCreate,
}: {
  drivers: DriverDescriptor[];
  busy: boolean;
  onClose: () => void;
  onCreate: (input: CreateProviderInstanceInput) => Promise<void>;
}) {
  const [selectedDriver, setSelectedDriver] = useState<ProviderDriverKind>(
    drivers[0]?.kind ?? 'codex',
  );
  const [displayName, setDisplayName] = useState('');
  const [binaryPath, setBinaryPath] = useState('');
  const [args, setArgs] = useState('');
  const [homePath, setHomePath] = useState('');
  const [shadowHomePath, setShadowHomePath] = useState('');

  const descriptor = drivers.find(d => d.kind === selectedDriver) ?? drivers[0];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!descriptor) return;
    await onCreate({
      driver: descriptor.kind,
      displayName: displayName.trim() || descriptor.displayName,
      binaryPath: binaryPath.trim(),
      ...(descriptor.kind === 'acp' ? { launchArgs: args.split('\n').map(arg => arg.trim()).filter(Boolean) } : {}),
      homePath: descriptor.kind === 'acp' ? '' : homePath.trim(),
      shadowHomePath: descriptor.supportsShadowHome ? shadowHomePath.trim() : '',
      enabled: true,
    });
  }

  return (
    <div
      className="ph-modal-backdrop"
      role="dialog"
      aria-modal="true"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); if (!busy) onClose(); }
      }}
      aria-labelledby="add-provider-title"
      onClick={e => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form className="ph-modal" onSubmit={e => void handleSubmit(e)}>
        <div className="ph-modal-head">
          <h2 id="add-provider-title">Add account</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close add provider dialog"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="ph-driver-grid" role="radiogroup" aria-label="Provider driver">
          {drivers.map(driver => {
            const active = driver.kind === selectedDriver;
            return (
              <button
                key={driver.kind}
                type="button"
                role="radio"
                aria-checked={active}
                className={`ph-driver-card ${active ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => setSelectedDriver(driver.kind)}
              >
                <ProviderIcon driver={driver.kind} size={18} />
                <span className="ph-driver-card-copy">
                  <strong>{driver.displayName}</strong>
                  <span>{driver.protocolLabel} · {driver.defaultBinary}</span>
                </span>
              </button>
            );
          })}
        </div>

        {descriptor && (
          <div className="ph-modal-fields">
            <label>
              Display name
              <input
                type="text"
                autoFocus
                aria-label="New provider display name"
                placeholder={`${descriptor.displayName} (e.g. Work or Personal)`}
                value={displayName}
                maxLength={120}
                disabled={busy}
                onChange={e => setDisplayName(e.target.value)}
              />
            </label>

            {selectedDriver === 'acp' ? <p className="ph-field-desc">{descriptor.safetyNote}</p> : <p className="ph-field-desc">
              LM Code creates a separate profile. Sign in with{' '}
              {selectedDriver === 'antigravity'
                ? 'Google'
                : formatDriverLabel(selectedDriver)}{' '}
              after adding it.
            </p>}
            <details className="ph-advanced" open={selectedDriver === 'acp' || undefined}>
            <summary>Custom CLI paths</summary>
            <label>
              {selectedDriver === 'acp' ? 'Absolute executable path' : 'Binary path (optional)'}
              <input
                type="text"
                required={selectedDriver === 'acp'}
                aria-label="New provider binary path"
                placeholder={descriptor.defaultBinary}
                value={binaryPath}
                disabled={busy}
                spellCheck={false}
                onChange={e => setBinaryPath(e.target.value)}
              />
            </label>

            {selectedDriver === 'acp' && <label>
              Arguments (one per line)
              <textarea aria-label="ACP launch arguments" value={args} disabled={busy}
                placeholder="--acp" spellCheck={false} onChange={e => setArgs(e.target.value)} />
              <small className="ph-field-desc">Each line is one argument. Leave out shell quotes and credentials.</small>
            </label>}
            {selectedDriver !== 'acp' && <label>
              {descriptor.supportsShadowHome ? 'CODEX_HOME path (optional)' : 'Profile / home directory (optional)'}
              <input
                type="text"
                aria-label="New provider home directory"
                placeholder={descriptor.defaultHomeDir}
                value={homePath}
                disabled={busy}
                spellCheck={false}
                onChange={e => setHomePath(e.target.value)}
              />
              <small className="ph-field-desc">
                Leave empty to get a separate folder, so this account's login doesn't replace your existing one.
              </small>
            </label>}

            {descriptor.supportsShadowHome && (
              <label>
                Shadow home path (keeps auth.json separate)
                <input
                  type="text"
                  aria-label="New provider shadow home path"
                  placeholder="~/.lm-code/codex/work"
                  value={shadowHomePath}
                  disabled={busy}
                  spellCheck={false}
                  onChange={e => setShadowHomePath(e.target.value)}
                />
              </label>
            )}
            </details>
          </div>
        )}

        <div className="ph-modal-foot">
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !descriptor}>
            <Plus size={14} />
            {busy ? 'Adding…' : 'Add account'}
          </button>
        </div>
      </form>
    </div>
  );
}
