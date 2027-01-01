import { open } from '@tauri-apps/plugin-dialog';
import { ExternalLink, FileInput, FolderPlus, Laptop, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { shortPath } from '../lib/shortPath';
import type { EnvironmentInfo, EnvironmentTool } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { OtherComputers } from './OtherComputers';
import type { Page } from './Sidebar';
import { Switch } from './ui/Fields';
import './EnvironmentsSettings.css';

/** What each program is good for here, and where it comes from. */
const PROGRAMS: Record<string, { name: string; text: string; url: string }> = {
  git: { name: 'Git', text: 'Diffs, commits, branches and worktrees.', url: 'https://git-scm.com/downloads' },
  gh: { name: 'GitHub CLI', text: 'Pull requests and issues on GitHub.', url: 'https://cli.github.com' },
  node: { name: 'Node.js', text: 'JavaScript, many MCP servers and the browser engine.', url: 'https://nodejs.org' },
  npx: { name: 'npx', text: 'Starts MCP servers without installing them. Comes with Node.js.', url: 'https://nodejs.org' },
  python: { name: 'Python', text: 'Python code, data and charts.', url: 'https://www.python.org/downloads/' },
  uv: { name: 'uv', text: 'Starts MCP servers written in Python.', url: 'https://docs.astral.sh/uv/' },
  docker: { name: 'Docker', text: 'MCP servers and tools in containers.', url: 'https://docs.docker.com/get-started/get-docker/' },
  ffmpeg: { name: 'FFmpeg', text: 'Project media and the microphone.', url: 'https://ffmpeg.org/download.html' },
  bun: { name: 'Bun', text: '', url: '' }, cargo: { name: 'Cargo', text: '', url: '' }, go: { name: 'Go', text: '', url: '' },
};
const FROM = { yours: 'added by you', shell: 'from your shell', system: '' } as const;
const gigabytes = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`;

export function EnvironmentsSettings({ onNavigate, onOpenLink, onOpenThreadFile }: { onNavigate?: (page: Page) => void; onOpenLink?: (url: string, title: string) => void; onOpenThreadFile?: () => void }) {
  const [info, setInfo] = useState<EnvironmentInfo>();
  const [tools, setTools] = useState<EnvironmentTool[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const look = useCallback(() => { setTools(undefined); return api.environmentTools().then(setTools, e => setError(errorMessage(e))); }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    void api.environmentInfo().then(found => { if (current) setInfo(found); }, e => { if (current) setError(errorMessage(e)); });
    void look();
    return () => { current = false; };
  }, [look]);
  async function save(shellPath: boolean, extra: string[]) {
    setBusy(true); setError('');
    try { setInfo(await api.saveEnvironment(shellPath, extra)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function addFolder() {
    try { const folder = await open({ directory: true, multiple: false, title: 'Choose a folder with programs' }); if (typeof folder === 'string' && info && !info.extra.includes(folder)) await save(info.shellPath, [...info.extra, folder]); }
    catch (e) { setError(errorMessage(e)); }
  }
  const missing = tools?.filter(tool => !tool.path && PROGRAMS[tool.id]?.text) ?? [], here = tools?.filter(tool => tool.path) ?? [];

  return <SettingsPage title="Environments" description="The computer your agents work on, what it offers them, and other computers with LM Code.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!nativeAvailable ? <SettingsEmpty icon={<Laptop size={20} />} title="Environments need the desktop app" /> : <>
      <SettingsSection title="This computer">
        <div className="preference-row environment-card"><span className="environment-icon" aria-hidden="true"><Laptop size={20} /></span>
          <div className="preference-copy"><span className="preference-title">{info?.name ?? '…'}</span>{info && <span className="preference-desc">{info.system}<br />{info.processors} processors, {gigabytes(info.memory)} memory{info.shell && <>, <code>{info.shell}</code></>}</span>}</div>
          {onNavigate && <button type="button" className="secondary" onClick={() => onNavigate('sharing')}>Use it from another device</button>}</div>
      </SettingsSection>

      <SettingsSection title="Programs" description="What agents, MCP servers and LM Code itself can use here." action={<button type="button" className="secondary" disabled={!tools} onClick={() => void look()}><RefreshCw size={13} aria-hidden="true" /> {tools ? 'Look again' : 'Looking…'}</button>}>
        {here.map(tool => <SettingsRow key={tool.id} title={PROGRAMS[tool.id]?.name ?? tool.id} note={tool.version ?? (tool.problem ? <span className="environment-problem">Does not start</span> : undefined)} description={tool.problem ?? (PROGRAMS[tool.id]?.text || undefined)}
          control={<span className="settings-path environment-path" title={tool.path!}>{shortPath(tool.path!)}</span>} />)}
        {missing.map(tool => <SettingsRow key={tool.id} title={PROGRAMS[tool.id].name} note="Not found" description={PROGRAMS[tool.id].text}
          control={<button type="button" className="secondary" onClick={() => onOpenLink?.(PROGRAMS[tool.id].url, PROGRAMS[tool.id].name)}>Get it <ExternalLink size={12} aria-hidden="true" /></button>} />)}
        {!tools && <p className="settings-foot" role="status">Looking for programs…</p>}
      </SettingsSection>

      <SettingsSection title="Where programs are looked for" description="Something works in your terminal and not here? Then it is in a folder LM Code does not know yet."
        action={<button type="button" className="secondary" disabled={!info || busy} onClick={() => void addFolder()}><FolderPlus size={13} aria-hidden="true" /> Add folder</button>}>
        {info?.restart && <div className="environment-restart" role="status"><span>This counts after a restart.</span><button type="button" className="secondary" onClick={() => void api.restartApp().catch(e => setError(errorMessage(e)))}>Restart LM Code</button></div>}
        {info?.hasShell !== false && <SettingsRow title="Look where your shell looks" description="Reads the PATH your start files set, so programs from Homebrew, nvm and others are found."
          control={id => <Switch id={id} label="Look where your shell looks" checked={info?.shellPath ?? true} disabled={!info || busy} onChange={on => void save(on, info!.extra)} />} />}
        {info?.extra.map(folder => <SettingsRow key={folder} title={<span className="settings-path">{folder}</span>} control={<button type="button" className="icon-button" aria-label={`Remove ${folder}`} title="Remove" disabled={busy} onClick={() => void save(info.shellPath, info.extra.filter(other => other !== folder))}><Trash2 size={14} /></button>} />)}
        {info && <div className="environment-folders"><button type="button" className="text-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Hide' : 'Show'} all {info.folders.length} folders</button>
          {all && <ol>{info.folders.map(folder => <li key={folder.path} data-missing={!folder.exists || undefined}><code>{folder.path}</code>{(FROM[folder.from] || !folder.exists) && <span>{[FROM[folder.from], !folder.exists && 'not there'].filter(Boolean).join(', ')}</span>}</li>)}</ol>}</div>}
      </SettingsSection>
    </>}
    <OtherComputers onOpenLink={onOpenLink} />
    {nativeAvailable && onOpenThreadFile && <SettingsSection title="Move a thread">
      <SettingsRow title="Open a thread from another computer" description="There, choose Continue elsewhere in the menu of the thread. The file brings its messages, unpushed commits and uncommitted edits."
        control={<button type="button" className="secondary" onClick={onOpenThreadFile}><FileInput size={13} aria-hidden="true" /> Open file…</button>} />
    </SettingsSection>}
  </SettingsPage>;
}
