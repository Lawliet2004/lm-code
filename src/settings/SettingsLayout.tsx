import type { ReactNode } from 'react';
import type { Project } from '../lib/types';
import { OptionSelect } from '../components/ui/OptionSelect';

/** Scope selector bar at the top of T3 Code-style settings views ("Applying settings for [All projects]"). */
export function SettingsScopeBar({
  projects,
  selectedProjectId,
  onSelectProjectId,
}: {
  projects?: Project[];
  selectedProjectId: string | null;
  onSelectProjectId: (projectId: string | null) => void;
}) {
  return (
    <div className="ph-scope-bar" role="region" aria-label="Settings scope">
      <span className="ph-scope-text">Account access</span>
      <OptionSelect
        className="ph-scope-select"
        label="Settings project scope"
        value={selectedProjectId ?? ''}
        onChange={id => onSelectProjectId(id || null)}
      >
        <option value="">All projects</option>
        {(projects ?? []).map(project => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </OptionSelect>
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
        {description && <p className="ph-field-desc">{description.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part))}</p>}
      </div>
      <div className="ph-field-control">{control}</div>
    </div>
  );
}

/** Shown in place of a list that could not be read. Saying "none" instead
 * would invite the user to save over entries they cannot see. */
export function SettingsLoadError({ what, error, onRetry, children }: {
  what: string; error: string; onRetry: () => void; children?: ReactNode;
}) {
  return (
    <div className="preference-row" role="alert">
      <div className="preference-copy">
        <span className="preference-title">Could not read your {what}</span>
        <span className="preference-desc">{error}</span>
        {children && <span className="preference-desc">Starting a new list replaces the saved one when you save.</span>}
      </div>
      {children}
      <button type="button" className="secondary" onClick={onRetry}>Try again</button>
    </div>
  );
}
