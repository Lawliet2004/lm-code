import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Folder, FolderOpen, FolderPlus, GitBranch, Plus, Search, X } from 'lucide-react';
import { requestClone } from '../lib/cloneRepository';
import { sortAndFilterProjects, useProjectSettings } from '../lib/projectSettings';
import type { Project } from '../lib/types';
import { ProjectIconBadge } from './ProjectIconBadge';

function formatProjectHint(path: string, name: string): string | null {
  const trimmed = path.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\\/g, '/');
  const homeShortened = normalized.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~');
  const parts = homeShortened.split('/').filter(Boolean);
  if (parts.length <= 1) return homeShortened === name ? null : homeShortened;
  const last = parts[parts.length - 1];
  const parentParts = last.toLowerCase() === name.toLowerCase() ? parts.slice(0, -1) : parts;
  if (parentParts.length === 0) return null;
  const prefix = homeShortened.startsWith('/') ? '/' : '';
  return `${prefix}${parentParts.join('/')}`;
}

function FolderOffIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m2 2 20 20" />
      <path d="M8.42 4H10l2 3h8a2 2 0 0 1 2 2v7.34" />
      <path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 1.66-1.97" />
    </svg>
  );
}

export interface ProjectPickerProps {
  projects?: Project[];
  activeProjectId?: string | null;
  projectName?: string;
  projectPath?: string;
  disabled?: boolean;
  nativeAvailable?: boolean;
  onSelectProject?: (id: string | null) => Promise<void> | void;
  onChooseProject?: () => Promise<boolean | void> | void;
  onError?: (message: string) => void;
}

export function ProjectPicker({
  projects = [],
  activeProjectId,
  projectName,
  projectPath,
  disabled = false,
  nativeAvailable = true,
  onSelectProject,
  onChooseProject,
  onError,
}: ProjectPickerProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [choosing, setChoosing] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const modalTitleId = useId();
  const projectSettings = useProjectSettings();

  const resolvedActiveId = useMemo(() => {
    if (activeProjectId !== undefined) return activeProjectId;
    if (projectPath) return projects.find(p => p.path === projectPath)?.id ?? null;
    if (projectName) return projects.find(p => p.name === projectName)?.id ?? null;
    return null;
  }, [activeProjectId, projectName, projectPath, projects]);

  const orderedProjects = useMemo(
    () => sortAndFilterProjects(projects, projectSettings, { keepId: resolvedActiveId }),
    [projects, projectSettings, resolvedActiveId],
  );

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return orderedProjects;
    return orderedProjects.filter(
      project => project.name.toLowerCase().includes(q) || project.path.toLowerCase().includes(q),
    );
  }, [orderedProjects, query]);

  useEffect(() => {
    if (!menuOpen) return;
    setQuery('');
    const frame = requestAnimationFrame(() => searchRef.current?.focus());

    function handlePointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!modalOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !choosing) {
        event.preventDefault();
        setModalOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [modalOpen, choosing]);

  const triggerDisabled = disabled || (!onSelectProject && !onChooseProject && projects.length === 0);

  async function handleSelect(id: string | null) {
    setMenuOpen(false);
    try {
      await onSelectProject?.(id);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    }
  }

  function openNewProjectModal() {
    setMenuOpen(false);
    setModalOpen(true);
  }

  async function handleAddFolder() {
    if (!onChooseProject || choosing) return;
    setChoosing(true);
    try {
      const selected = await onChooseProject();
      if (selected !== false) {
        setModalOpen(false);
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setChoosing(false);
    }
  }

  const ambiguous = projectPath && (projects.filter(p => p.name === projectName).length > 1 ||
    (projects.length > 0 && !projects.some(p => p.path === projectPath)));
  const label = ambiguous ? projectPath : projectName || 'No Project';
  const title = projectPath || projectName || 'Select project';

  return (
    <div className="project-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`composer-meta-item${menuOpen ? ' is-open' : ''}`}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        disabled={triggerDisabled}
        onClick={() => setMenuOpen(open => !open)}
      >
        <span className="composer-meta-badge" aria-hidden="true">
          {projectName ? <FolderOpen size={13} strokeWidth={2} /> : <Folder size={13} strokeWidth={1.85} />}
        </span>
        <span className="composer-meta-name">{label}</span>
        <ChevronDown size={12} aria-hidden="true" className="project-picker-chevron" />
      </button>

      {menuOpen && (
        <div className="project-picker-popover" role="dialog" aria-label="Select project">
          <div className="project-picker-path" aria-label="Current workspace">
            {projectPath || 'No project folder attached'}
          </div>
          <div className="project-picker-search">
            <div className="project-picker-search-field">
              <Search size={14} className="project-picker-search-icon" aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search Projects"
                aria-label="Search Projects"
                className="project-picker-search-input"
              />
              {query && (
                <button
                  type="button"
                  className="project-picker-search-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  <X size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="project-picker-list" role="listbox" aria-label="Projects">
            {filteredProjects.length > 0 ? (
              filteredProjects.map(project => {
                const isSelected = resolvedActiveId === project.id;
                const pathHint = formatProjectHint(project.path, project.name);
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-label={project.name}
                    className={`project-picker-item${isSelected ? ' is-selected' : ''}`}
                    title={project.path}
                    onClick={() => void handleSelect(project.id)}
                  >
                    <span className="project-picker-item-icon" aria-hidden="true">
                      {projectSettings[project.id]?.icon && projectSettings[project.id]?.icon?.kind !== 'auto' ? (
                        <ProjectIconBadge
                          projectId={project.id}
                          name={project.name}
                          config={projectSettings[project.id]?.icon}
                          size="xs"
                        />
                      ) : isSelected ? (
                        <FolderOpen size={15} strokeWidth={1.9} />
                      ) : (
                        <Folder size={15} strokeWidth={1.75} />
                      )}
                    </span>
                    <span className="project-picker-item-copy">
                      <span className="project-picker-item-name">{project.name}</span>
                      {pathHint && (
                        <span className="project-picker-item-path" aria-hidden="true">
                          {pathHint}
                        </span>
                      )}
                    </span>
                    {isSelected && <Check size={14} strokeWidth={2.2} className="project-picker-check" aria-hidden="true" />}
                  </button>
                );
              })
            ) : (
              <div className="project-picker-empty">
                {query.trim() ? 'No matching projects' : 'No projects yet'}
              </div>
            )}
          </div>

          <div className="project-picker-footer">
            <button
              type="button"
              className="project-picker-action project-picker-action-new"
              onClick={openNewProjectModal}
            >
              <span className="project-picker-item-icon" aria-hidden="true">
                <FolderPlus size={15} strokeWidth={1.8} />
              </span>
              <span className="project-picker-item-name">New Project</span>
            </button>

            <button
              type="button"
              className={`project-picker-action project-picker-action-none${!resolvedActiveId && !projectName ? ' is-selected' : ''}`}
              aria-pressed={!resolvedActiveId && !projectName}
              onClick={() => void handleSelect(null)}
            >
              <span className="project-picker-item-icon" aria-hidden="true">
                <FolderOffIcon size={15} />
              </span>
              <span className="project-picker-item-name">No Project</span>
              {!resolvedActiveId && !projectName && (
                <Check size={14} strokeWidth={2.2} className="project-picker-check" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      )}

      {modalOpen && createPortal(
        <div
          className="project-folder-backdrop"
          onPointerDown={event => {
            if (event.target === event.currentTarget && !choosing) {
              setModalOpen(false);
              triggerRef.current?.focus();
            }
          }}
        >
          <div
            className="project-folder-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={modalTitleId}
          >
            <h2 id={modalTitleId} className="project-folder-title">Select Folder(s)</h2>
            <button
              type="button"
              className="project-folder-add-btn"
              disabled={!nativeAvailable || !onChooseProject || choosing}
              onClick={() => void handleAddFolder()}
            >
              <Plus size={16} strokeWidth={2} aria-hidden="true" />
              <span>{choosing ? 'Choosing…' : 'Add Folder'}</span>
            </button>
            <button
              type="button"
              className="project-folder-add-btn"
              disabled={!nativeAvailable || !onChooseProject || choosing}
              onClick={() => { setModalOpen(false); requestClone(); }}
            >
              <GitBranch size={16} strokeWidth={2} aria-hidden="true" />
              <span>Clone Repository</span>
            </button>
            <div className="project-folder-footer">
              <button
                type="button"
                className="project-folder-skip-btn"
                disabled={choosing}
                onClick={() => {
                  setModalOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                Skip
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
