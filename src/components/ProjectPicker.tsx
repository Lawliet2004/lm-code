import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Folder, FolderOpen, FolderPlus, Plus, Search } from 'lucide-react';
import type { Project } from '../lib/types';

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

  const resolvedActiveId = useMemo(() => {
    if (activeProjectId !== undefined) return activeProjectId;
    if (projectPath) return projects.find(p => p.path === projectPath)?.id ?? null;
    if (projectName) return projects.find(p => p.name === projectName)?.id ?? null;
    return null;
  }, [activeProjectId, projectName, projectPath, projects]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      project => project.name.toLowerCase().includes(q) || project.path.toLowerCase().includes(q),
    );
  }, [projects, query]);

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

  const label = projectName || 'No Project';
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
          <div className="project-picker-search">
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
          </div>

          <div className="project-picker-list" role="listbox" aria-label="Projects">
            {filteredProjects.length > 0 ? (
              filteredProjects.map(project => {
                const isSelected = resolvedActiveId === project.id;
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`project-picker-item${isSelected ? ' is-selected' : ''}`}
                    title={project.path}
                    onClick={() => void handleSelect(project.id)}
                  >
                    <Folder size={15} strokeWidth={1.75} className="project-picker-item-icon" aria-hidden="true" />
                    <span className="project-picker-item-name">{project.name}</span>
                    {isSelected && <Check size={14} strokeWidth={2} className="project-picker-check" aria-hidden="true" />}
                  </button>
                );
              })
            ) : (
              <div className="project-picker-empty">
                {query.trim() ? 'No matching projects' : 'No projects yet'}
              </div>
            )}
          </div>

          <div className="project-picker-section">
            <button
              type="button"
              className="project-picker-action"
              onClick={openNewProjectModal}
            >
              <FolderPlus size={15} strokeWidth={1.75} className="project-picker-item-icon" aria-hidden="true" />
              <span className="project-picker-item-name">New Project</span>
            </button>
          </div>

          <div className="project-picker-section">
            <button
              type="button"
              className={`project-picker-action${!resolvedActiveId && !projectName ? ' is-selected' : ''}`}
              aria-pressed={!resolvedActiveId && !projectName}
              onClick={() => void handleSelect(null)}
            >
              <span className="project-picker-item-icon">
                <FolderOffIcon size={15} />
              </span>
              <span className="project-picker-item-name">No Project</span>
              {!resolvedActiveId && !projectName && (
                <Check size={14} strokeWidth={2} className="project-picker-check" aria-hidden="true" />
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
