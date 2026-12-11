import type { ReactNode } from 'react';
import { Monitor } from 'lucide-react';
import type { Project } from '../lib/types';

/** Scope selector bar at the top of T3 Code-style settings views ("Applying settings for [All projects]"). */
export function SettingsScopeBar({
  projects,
  selectedProjectId,
  onSelectProjectId,
  hostLabel = 'This device',
}: {
  projects?: Project[];
  selectedProjectId: string | null;
  onSelectProjectId: (projectId: string | null) => void;
  hostLabel?: string;
}) {
  return (
    <div className="ph-scope-bar" role="region" aria-label="Settings scope">
      <span className="ph-scope-text">Applying settings for</span>
      <select
        className="ph-scope-select"
        aria-label="Settings project scope"
        value={selectedProjectId ?? ''}
        onChange={e => onSelectProjectId(e.target.value || null)}
      >
        <option value="">All projects</option>
        {(projects ?? []).map(project => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      <span className="ph-scope-text">on</span>
      <span className="ph-scope-host">
        <Monitor size={13} aria-hidden="true" />
        <span>{hostLabel}</span>
      </span>
    </div>
  );
}

export function SettingsDetailSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ph-detail-section">
      <div className="ph-detail-section-head">
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
        {action && <div className="ph-detail-section-action">{action}</div>}
      </div>
      <div className="ph-detail-section-body">{children}</div>
    </section>
  );
}

export function SettingsFieldRow({
  label,
  description,
  htmlFor,
  control,
}: {
  label: string;
  description?: string;
  htmlFor?: string;
  control: ReactNode;
}) {
  return (
    <div className="ph-field-row">
      <div className="ph-field-copy">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="ph-field-label">
            {label}
          </label>
        ) : (
          <span className="ph-field-label">{label}</span>
        )}
        {description && <p className="ph-field-desc">{description}</p>}
      </div>
      <div className="ph-field-control">{control}</div>
    </div>
  );
}
