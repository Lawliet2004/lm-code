import { RotateCcw } from 'lucide-react';
import { useId, useMemo, type ReactNode } from 'react';
import { ProjectIconBadge } from '../components/ProjectIconBadge';
import { Select, type SelectOption } from '../components/ui/Select';
import { useProjectSettings, sortAndFilterProjects } from '../lib/projectSettings';
import type { Project } from '../lib/types';

/** The heading, column and spacing every settings page shares. */
export function SettingsPage({ title, description, actions, scope, wide, className = '', children }: {
  title: string; description?: ReactNode; actions?: ReactNode; scope?: ReactNode; wide?: boolean; className?: string; children: ReactNode;
}) {
  return <div className={`settings-page ${className}`} data-wide={wide || undefined}>
    <div className="page-heading page-heading-row">
      <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
      {(scope || actions) && <div className="page-heading-end">{scope}{actions}</div>}
    </div>
    {children}
  </div>;
}

export function SettingsSection({ title, description, action, plain, children, className = '' }: {
  title: string; description?: ReactNode; action?: ReactNode;
  /** Without the frame around the rows. */
  plain?: boolean; children: ReactNode; className?: string;
}) {
  const id = useId();
  return <section className={`preference-section ${className}`} aria-labelledby={id}>
    <div className="preference-section-heading">
      <div><h2 id={id}>{title}</h2>{description && <p>{description}</p>}</div>
      {action && <div className="preference-section-action">{action}</div>}
    </div>
    {plain ? children : <div className="preference-group">{children}</div>}
  </section>;
}

/** One setting: what it is on the left, how to change it on the right. */
export function SettingsRow({ title, description, note, control, onReset, resetLabel, stacked, className = '', children }: {
  title: ReactNode; description?: ReactNode;
  /** A short remark next to the title, such as where the value comes from. */
  note?: ReactNode;
  /** Gets the id its label points to. */
  control?: ReactNode | ((id: string) => ReactNode);
  /** Shown when the value is not the default. */
  onReset?: () => void; resetLabel?: string;
  /** Puts the control below the text, for long fields. */
  stacked?: boolean; className?: string; children?: ReactNode;
}) {
  const id = useId();
  const labelled = typeof control === 'function';
  const name = typeof title === 'string' ? title.toLowerCase() : 'this setting';
  return <div className={`preference-row ${stacked ? 'preference-row-stacked' : ''} ${className}`}>
    <div className="preference-copy">
      <span className="preference-title-line">
        {labelled ? <label className="preference-title" htmlFor={id}>{title}</label> : <span className="preference-title">{title}</span>}
        {note && <span className="preference-note">{note}</span>}
        {onReset && <button type="button" className="preference-reset" aria-label={resetLabel ?? `Reset ${name} to default`}
          title={resetLabel ?? 'Reset to default'} onClick={onReset}><RotateCcw size={12} aria-hidden="true" /></button>}
      </span>
      {description && <span className="preference-desc">{description}</span>}
      {!stacked && children}
    </div>
    {control !== undefined && <div className="preference-control">{labelled ? control(id) : control}</div>}
    {stacked && children}
  </div>;
}

/** Says what is missing and what to do about it. */
export function SettingsEmpty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="settings-empty" role="status">
    {icon && <span className="settings-empty-icon" aria-hidden="true">{icon}</span>}
    <strong>{title}</strong>
    {children && <p>{children}</p>}
    {action}
  </div>;
}

const ALL = '';
/** Chooses whether the page edits everyone's defaults or one project. */
export function ProjectScope({ projects, value, onChange, all = 'All projects', label = 'Settings for' }: {
  projects: Project[]; value: string | null; onChange: (id: string | null) => void;
  /** Leave the choice of every project out with `null`. */
  all?: string | null; label?: string;
}) {
  const saved = useProjectSettings();
  const options = useMemo((): SelectOption[] => [
    ...(all === null ? [] : [{ value: ALL, label: all }]),
    ...sortAndFilterProjects(projects, saved, { includeArchived: true }).map(project => ({
      value: project.id, label: project.name, hint: project.path, group: all === null ? undefined : 'Projects',
      icon: <ProjectIconBadge projectId={project.id} name={project.name} config={saved[project.id]?.icon} size="xs" />,
    })),
  ], [projects, saved, all]);
  return <span className="project-scope"><span aria-hidden="true">{label}</span>
    <Select label="Project" value={value ?? ALL} options={options} onChange={id => onChange(id || null)} searchable={projects.length > 8} placeholder="No projects" />
  </span>;
}
