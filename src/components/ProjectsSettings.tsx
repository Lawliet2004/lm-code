import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, FolderPlus, GitBranch, ImageUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { requestClone } from '../lib/cloneRepository';
import { parseShortcut, shortcutText } from '../lib/keybindings';
import {
  loadProjectActions, PROJECT_ICON_PRESETS, PROJECT_ICON_TONES, PROJECT_SCRIPTS_CHANGED_EVENT, readProjectIconFile, resolveProjectIconTone, saveProjectActions,
  updateProjectSettings, useProjectSettings, type ProjectActionItem, type ProjectIconConfig,
} from '../lib/projectSettings';
import { removeProject, type DeleteChats } from '../lib/removeProject';
import { shortPath } from '../lib/shortPath';
import { updateGlobalThreadSettings, updateScopedThreadSetting, useThreadSettings } from '../lib/threadSettings';
import type { Project, WorkspaceIndex } from '../lib/types';
import { ProjectScope, SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ImportActions } from './ImportActions';
import type { ModelSources } from './ModelChoice';
import { NewThreadDefaults, type SetDefaultModel } from './NewThreadDefaults';
import { ProjectIconBadge, ProjectPresetGlyph } from './ProjectIconBadge';
import { ProjectRepository, type RepositoryPage } from './ProjectRepository';
import { ConfirmButton } from './ui/ConfirmButton';
import { Switch, TextField } from './ui/Fields';
import { FolderField } from './ui/FolderField';
import { Keys } from './ui/Keys';
import { menuKeys, Popover } from './ui/Popover';
import { ShortcutField } from './ui/ShortcutField';
import './ProjectsSettings.css';

export interface ProjectsSettingsProps {
  projects: Project[];
  activeProjectId: string | null;
  activeProjectPath?: string;
  workspaceIndex?: WorkspaceIndex;
  onWorkspaceChange?: (index: WorkspaceIndex) => void;
  onDeleteConversations?: DeleteChats;
  onChooseWorkspace: (path: string) => Promise<string>;
  /** Open a Git page for this project's folder. */
  onOpenGit?: (page: RepositoryPage, root: string) => void;
  sources: ModelSources;
  onSetDefault?: SetDefaultModel;
}

export function ProjectsSettings({ projects, activeProjectId, activeProjectPath, workspaceIndex, onWorkspaceChange, onDeleteConversations, onChooseWorkspace, onOpenGit, sources, onSetDefault }: ProjectsSettingsProps) {
  const saved = useProjectSettings();
  const { addProjectStartsIn, defaults } = useThreadSettings();
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const project = projects.find(item => item.id === picked) ?? projects.find(item => item.id === activeProjectId)
    ?? projects.find(item => item.path === activeProjectPath) ?? projects[0] ?? null;

  async function openFolder() {
    setMenu(false); setAdding(true); setError('');
    try {
      const folder = await open({ directory: true, multiple: false, title: 'Add a project folder', ...(/^(?:\/|[A-Za-z]:)/.test(addProjectStartsIn) && { defaultPath: addProjectStartsIn }) });
      if (typeof folder === 'string') setPicked(await onChooseWorkspace(folder) || null);
    } catch (e) { setError(errorMessage(e)); }
    finally { setAdding(false); }
  }
  const addButton = <><button ref={add} type="button" className="secondary" disabled={!nativeAvailable || adding} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
    <FolderPlus size={14} aria-hidden="true" /> {adding ? 'Adding…' : 'Add project'}</button>
    <Popover open={menu} onClose={() => setMenu(false)} anchor={add} align="end" role="menu" label="Add a project" className="ui-menu" onKeyDown={menuKeys}>
      <button type="button" role="menuitem" onClick={() => void openFolder()}><FolderOpen size={14} aria-hidden="true" /> Open a folder…</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(false); requestClone(); }}><GitBranch size={14} aria-hidden="true" /> Clone a repository…</button>
    </Popover></>;

  return <SettingsPage title="Projects" description="The folders you work in, and what is special about each one." className="projects-page"
    scope={projects.length > 0 && <ProjectScope projects={projects} value={project?.id ?? null} onChange={setPicked} all={null} label="Project" />} actions={projects.length > 0 && addButton}>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!project ? <SettingsEmpty icon={<FolderPlus size={20} />} title="No projects yet" action={addButton}>Add a folder to give threads a place to work, with its own name, actions and defaults.</SettingsEmpty> : <>
      <Identity key={project.id} project={project} onError={setError} onSave={async next => {
        const index = await api.saveProject(next);
        onWorkspaceChange?.(index);
      }} />
      {onOpenGit && <ProjectRepository key={project.path} root={project.path} onOpen={onOpenGit} />}
      <NewThreadDefaults key={`new-${project.id}`} project={project.id} sources={sources} onSetDefault={onSetDefault} />
      <Actions key={`actions-${project.path}`} root={project.path} />
    </>}

    <SettingsSection title="Adding projects">
      <SettingsRow title="Folder for new projects" description="Where the folder picker opens and clones are put."
        onReset={addProjectStartsIn ? () => { updateGlobalThreadSettings({ addProjectStartsIn: '' }); } : undefined}
        control={id => <FolderField id={id} label="Folder for new projects" title="Choose where new projects go" value={addProjectStartsIn} placeholder="~/" maxLength={512}
          onCommit={value => { updateGlobalThreadSettings({ addProjectStartsIn: value }); }} />} />
      <SettingsRow title="Sort clones by server and owner" description={<>Puts them in folders such as <code>github.com/owner/name</code>.</>}
        control={id => <Switch id={id} label="Sort clones by server and owner" checked={defaults.cloneIntoHostFolders} onChange={value => { updateScopedThreadSetting(null, 'cloneIntoHostFolders', value); }} />} />
    </SettingsSection>

    {project && <SettingsSection title="Remove">
      <SettingsRow title="Archive this project" note={saved[project.id]?.archived ? 'Archived' : undefined} description={saved[project.id]?.archived ? 'It is left out of project lists. Its threads and files are kept.' : 'Leaves it out of project lists. Its threads and files are kept.'}
        control={<button type="button" className="secondary" onClick={() => { updateProjectSettings(project.id, { archived: !saved[project.id]?.archived }); }}>{saved[project.id]?.archived ? 'Bring back' : 'Archive'}</button>} />
      <SettingsRow title="Remove this project" description="Takes it out of LM Code together with its threads. The files on disk stay."
        control={<RemoveButton project={project} index={workspaceIndex} onDelete={onDeleteConversations} onError={setError} onRemoved={next => { onWorkspaceChange?.(next); setPicked(next.projects[0]?.id ?? null); }} />} />
    </SettingsSection>}
  </SettingsPage>;
}

function RemoveButton({ project, index, onDelete, onError, onRemoved }: {
  project: Project; index?: WorkspaceIndex; onDelete?: DeleteChats; onError: (message: string) => void; onRemoved: (index: WorkspaceIndex) => void;
}) {
  const [busy, setBusy] = useState(false);
  return <button type="button" className="secondary danger" disabled={busy || !index} onClick={async () => {
    setBusy(true); onError('');
    // It asks what should happen to the project's threads.
    try { const next = await removeProject(project, index!, onDelete); if (next) onRemoved(next); }
    catch (e) { onError(errorMessage(e)); }
    finally { setBusy(false); }
  }}><Trash2 size={14} aria-hidden="true" /> {busy ? 'Removing…' : 'Remove…'}</button>;
}

/* Name and icon ----------------------------------------------------------- */

function iconName(config?: ProjectIconConfig): string {
  if (!config || config.kind === 'auto') return 'Its initials';
  if (config.kind === 'image') return config.fileName || 'Your picture';
  return PROJECT_ICON_PRESETS.find(item => item.id === config.icon)?.label ?? 'Icon';
}

function Identity({ project, onSave, onError }: { project: Project; onSave: (project: Project) => Promise<void>; onError: (message: string) => void }) {
  const settings = useProjectSettings()[project.id] ?? {};
  const [choosing, setChoosing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const tone = resolveProjectIconTone(project.id, settings.icon);
  const preset = settings.icon?.kind === 'icon' ? settings.icon.icon : null;
  const setIcon = (icon: ProjectIconConfig) => { updateProjectSettings(project.id, { icon }); };
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    try { setIcon({ kind: 'image', dataUrl: await readProjectIconFile(chosen), fileName: chosen.name }); setChoosing(false); onError(''); }
    catch (e) { onError(errorMessage(e)); }
  }
  return <SettingsSection title="About this project">
    <SettingsRow title="Name" description={<span className="settings-path" title={project.path}>{shortPath(project.path)}</span>}
      control={id => <TextField id={id} label="Name" value={project.name} maxLength={120} disabled={!nativeAvailable}
        onCommit={async name => { if (!name) throw new Error('A project needs a name.'); await onSave({ ...project, name }); }} />} />
    <SettingsRow title="Icon" description={iconName(settings.icon)} onReset={settings.icon && settings.icon.kind !== 'auto' ? () => setIcon({ kind: 'auto' }) : undefined}
      control={<span className="project-icon-control">
        <ProjectIconBadge projectId={project.id} name={project.name} config={settings.icon} size="md" />
        <button ref={trigger} type="button" className="secondary" aria-haspopup="dialog" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>Change</button>
        <Popover open={choosing} onClose={() => setChoosing(false)} anchor={trigger} align="end" role="dialog" label="Choose a project icon" className="project-icon-picker">
          <div className="project-icon-grid" role="group" aria-label="Icon">
            {PROJECT_ICON_PRESETS.map(item => <button key={item.id} type="button" aria-label={item.label} title={item.label} aria-pressed={preset === item.id}
              onClick={() => setIcon({ kind: 'icon', icon: item.id, tone })}><ProjectPresetGlyph icon={item.id} size={16} /></button>)}
          </div>
          <div className="project-icon-tones" role="group" aria-label="Color">
            {PROJECT_ICON_TONES.map(item => <button key={item.id} type="button" data-tone={item.id} aria-label={item.label} title={item.label} aria-pressed={tone === item.id}
              onClick={() => setIcon(preset ? { kind: 'icon', icon: preset, tone: item.id } : { kind: 'auto', tone: item.id })} />)}
          </div>
          <div className="project-icon-more">
            <button type="button" className="secondary" onClick={() => setIcon({ kind: 'auto' })}>Initials</button>
            <button type="button" className="secondary" onClick={() => file.current?.click()}><ImageUp size={14} aria-hidden="true" /> Picture…</button>
          </div>
        </Popover>
        <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Project picture" onChange={event => void upload(event)} />
      </span>} />
    <SettingsRow title="Pin" description="Keeps it at the top of project lists."
      control={id => <Switch id={id} label="Pin" checked={Boolean(settings.pinned)} onChange={pinned => { updateProjectSettings(project.id, { pinned }); }} />} />
  </SettingsSection>;
}

/* Actions ----------------------------------------------------------------- */

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `action-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);

function Actions({ root }: { root: string }) {
  const [actions, setActions] = useState(() => loadProjectActions(root));
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  useEffect(() => {
    // Thread details add and remove actions too.
    const sync = () => setActions(loadProjectActions(root));
    window.addEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(PROJECT_SCRIPTS_CHANGED_EVENT, sync); window.removeEventListener('storage', sync); };
  }, [root]);
  const save = (next: ProjectActionItem[]) => { setActions(next); saveProjectActions(root, next); };
  const NEW = 'new';
  return <SettingsSection title="Actions" description="Commands for this project. They run in its terminal, from thread details or with a shortcut."
    action={<span className="settings-pair">
      {nativeAvailable && !importing && <button type="button" className="secondary" onClick={() => setImporting(true)}>Import…</button>}
      <button type="button" className="secondary" disabled={editing === NEW} onClick={() => setEditing(NEW)}><Plus size={14} aria-hidden="true" /> Add action</button></span>}>
    {editing === NEW && <ActionForm onCancel={() => setEditing(null)} onSave={action => { save([...actions, { ...action, id: newId() }]); setEditing(null); }} />}
    {importing && <ImportActions root={root} actions={actions} onClose={() => setImporting(false)} onImport={chosen => {
      const found = new Map(chosen.map(action => [action.name, action.command]));
      save([
        ...actions.map(item => (found.has(item.name) ? { ...item, command: found.get(item.name)! } : item)),
        ...chosen.filter(action => !actions.some(item => item.name === action.name)).map(({ name, command }) => ({ id: newId(), name, command })),
      ]);
      setImporting(false);
    }} />}
    {actions.map(action => editing === action.id
      ? <ActionForm key={action.id} action={action} onCancel={() => setEditing(null)} onSave={next => { save(actions.map(item => (item.id === action.id ? { ...next, id: action.id } : item))); setEditing(null); }} />
      : <div key={action.id} className="preference-row project-action">
          <div className="preference-copy">
            <span className="preference-title-line"><span className="preference-title">{action.name}</span>{action.setup && <span className="preference-note">Runs in new worktrees</span>}</span>
            <code title={action.command}>{action.command}</code>
          </div>
          <span className="settings-pair">
            {action.shortcut && <ActionKeys text={action.shortcut} />}
            <button type="button" className="icon-button" aria-label={`Edit ${action.name}`} title="Edit" onClick={() => setEditing(action.id)}><Pencil size={14} /></button>
            <ConfirmButton className="icon-button project-action-remove" label={`Remove ${action.name}`} confirm="Remove" title="Remove" icon={<Trash2 size={14} />}
              onConfirm={() => save(actions.filter(item => item.id !== action.id))} />
          </span>
        </div>)}
    {!actions.length && editing !== NEW && !importing && <p className="project-actions-none">No actions yet. A dev server, a test run or a build are good ones to start with.</p>}
  </SettingsSection>;
}

/** Older actions have shortcuts that were typed by hand. */
function ActionKeys({ text }: { text: string }) {
  const parsed = parseShortcut(text);
  return parsed ? <Keys shortcut={shortcutText(parsed)} /> : <span className="preference-note" title="This shortcut cannot be read. Record it again.">{text}</span>;
}

function ActionForm({ action, onSave, onCancel }: { action?: ProjectActionItem; onSave: (action: Omit<ProjectActionItem, 'id'>) => void; onCancel: () => void }) {
  const [name, setName] = useState(action?.name ?? '');
  const [command, setCommand] = useState(action?.command ?? '');
  const [shortcut, setShortcut] = useState(() => { const parsed = action?.shortcut ? parseShortcut(action.shortcut) : undefined; return parsed ? shortcutText(parsed) : ''; });
  const [setup, setSetup] = useState(Boolean(action?.setup));
  const ready = Boolean(name.trim() && command.trim());
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  return <form className="project-action-form" aria-label={action ? `Edit ${action.name}` : 'New action'}
    onSubmit={event => { event.preventDefault(); if (ready) onSave({ name: name.trim(), command: command.trim(), shortcut: shortcut || undefined, ...(setup && { setup: true }) }); }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <label>Name<input ref={first} type="text" value={name} maxLength={80} placeholder="Dev server" onChange={event => setName(event.target.value)} /></label>
    <label className="is-command">Command<input type="text" value={command} maxLength={4000} placeholder="npm run dev" autoComplete="off" spellCheck={false} onChange={event => setCommand(event.target.value)} /></label>
    <label>Shortcut<ShortcutField small value={shortcut} onChange={setShortcut} label="Shortcut for this action" hint="Optional: press keys" /></label>
    <label className="is-check"><input type="checkbox" checked={setup} onChange={event => setSetup(event.target.checked)} /><span>Run it in every new worktree before the agent starts<small>For setup such as installing packages. The thread waits until it is done.</small></span></label>
    <span className="project-action-buttons">
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      <button type="submit" className="primary" disabled={!ready}>{action ? 'Save' : 'Add action'}</button>
    </span>
  </form>;
}
