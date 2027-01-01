import { BrainCircuit } from 'lucide-react';
import { useState } from 'react';
import { api, nativeAvailable } from '../lib/api';
import type { Project } from '../lib/types';
import { ProjectScope, SettingsEmpty, SettingsPage } from '../settings/ui';
import { MemorySettings } from './MemorySettings';
import { NoteFolders } from './NoteFolders';
import { ProjectDocuments } from './ProjectDocuments';
import { SearchSharing } from './SearchSharing';
import { SearchSettings } from './SemanticSearch';

/** What agents can know about a project, and what may leave this computer. */
export function ContextSettings({ projects, activeProjectId, activeProjectPath, busy }: {
  projects: Project[]; activeProjectId?: string | null; activeProjectPath?: string; busy: boolean;
}) {
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const project = picked === undefined ? projects.find(item => item.id === activeProjectId) ?? projects.find(item => item.path === activeProjectPath) : projects.find(item => item.id === picked);
  const root = project?.path;
  return <SettingsPage title="Context and memory" description="What agents can look up about a project. Everything here is made and kept on this computer." className="context-page"
    scope={<ProjectScope projects={projects} value={project?.id ?? null} onChange={setPicked} all="No project" label="Project" />}>
    {!nativeAvailable ? <SettingsEmpty icon={<BrainCircuit size={20} />} title="This needs the desktop app" /> : <>
      {root && typeof api.retrievalStatus === 'function' && <SearchSettings key={`search-${root}`} root={root} />}
      <ProjectDocuments key={root} root={root} busy={busy} />
      {root && typeof api.retrievalFolders === 'function' && <NoteFolders key={`notes-${root}`} root={root} />}
      <MemorySettings key={`memory-${root ?? 'global'}`} root={root} disabled={busy} nativeAvailable />
      {root && typeof api.retrievalSharing === 'function' && <SearchSharing key={`sharing-${root}`} root={root} />}
    </>}
  </SettingsPage>;
}
