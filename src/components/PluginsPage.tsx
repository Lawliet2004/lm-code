import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, AudioLines, BookOpen, Box, Boxes, Bug, ChartNoAxesCombined, Check, Clapperboard, CloudUpload, CreditCard, Database, Film, FlaskConical, Flame, FolderGit2, Frame,
  GitCommitHorizontal, GitPullRequest, Globe, Hammer, ImageMinus, Images, LayoutTemplate, ListTodo, NotebookPen, Palette, PenTool, Plug, Plus, Scissors, ScrollText, Search,
  Sparkles, SquareKanban, Telescope, Type, UserRound, type LucideIcon,
} from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import catalog from '../lib/catalog.json';
import pluginCatalog from '../lib/pluginCatalog.json';
import type { ConnectorView, PluginBundle, SkillView } from '../lib/types';
import type { McpDraft } from '../lib/mcpImport';
import { AddMcpServer } from './AddMcpServer';
import { McpServers } from './McpServers';
import type { Page } from './Sidebar';
import { MarkdownView } from './MarkdownView';
import { PluginSettings } from './PluginSettings';
import './Plugins.css';

/** The person's own copy of a server that a plugin suggests. */
const ownServer = (name: string, connectors?: ConnectorView[]) => connectors?.find(item => item.name === name && (item.authType === 'local' || item.id.startsWith('custom-')));
const draftOf = (server: NonNullable<PluginBundle['servers']>[number]): McpDraft => server.url
  ? { kind: 'remote', name: server.name, url: server.url, auth: { type: 'oauth' }, token: '' }
  : { kind: 'local', name: server.name, command: server.command ?? '', args: server.args ?? [], env: {} };

const PRESETS: PluginBundle[] = pluginCatalog.plugins.map(plugin => ({ ...plugin, installed: false }));
const ICONS: Record<string, [LucideIcon, string]> = {
  github: [GitPullRequest, 'reasoning'], linear: [ListTodo, 'command'], atlassian: [SquareKanban, 'command'], notion: [NotebookPen, 'tool'],
  sentry: [Bug, 'reasoning'], supabase: [Database, 'read'], stripe: [CreditCard, 'command'], posthog: [ChartNoAxesCombined, 'edit'],
  'web-research': [Telescope, 'web'], 'web-search': [Globe, 'web'], firecrawl: [Flame, 'edit'], deepwiki: [FolderGit2, 'read'],
  notebooks: [FlaskConical, 'edit'], 'web-artifacts': [LayoutTemplate, 'web'], 'extension-builder': [Hammer, 'tool'], 'git-workflow': [GitCommitHorizontal, 'read'],
  'video-editing': [Scissors, 'reasoning'], hyperframes: [Clapperboard, 'command'], canva: [Palette, 'web'], runway: [Film, 'reasoning'], fal: [Sparkles, 'edit'],
  replicate: [Boxes, 'tool'], heygen: [UserRound, 'command'], elevenlabs: [AudioLines, 'reasoning'], recraft: [PenTool, 'edit'], ideogram: [Type, 'command'],
  photoroom: [ImageMinus, 'web'], cloudinary: [Images, 'command'], vimeo: [CloudUpload, 'web'], blender: [Box, 'edit'], figma: [Frame, 'reasoning'],
};
const title = (id: string) => id.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
const connectorInfo = (id: string) => catalog.connectors.find(item => item.name === id);
const skillInfo = (id: string) => catalog.skills.find(item => item.name === id);

function PluginIcon({ id, size = 18 }: { id: string; size?: number }) {
  const [Icon, tone] = ICONS[id] ?? [Plug, 'tool'];
  return <span className="plugin-icon" data-tone={tone} aria-hidden="true"><Icon size={size} /></span>;
}

/** What the bundle holds, in a few words. */
function contents(plugin: PluginBundle) {
  const part = (count: number, one: string, many: string) => count ? `${count} ${count === 1 ? one : many}` : '';
  return [part(plugin.connectors.length + (plugin.servers?.length ?? 0), 'MCP server', 'MCP servers'), part(plugin.skills.length, 'skill', 'skills'), part(plugin.rules.length, 'rule', 'rules')].filter(Boolean).join(' · ');
}

export interface PluginsPageProps {
  /** Tool sources the current chat may use. */
  selectedConnectors: string[];
  onSelectConnectors: (ids: string[]) => void;
  busy: boolean;
  /** The open project, where a new local server starts. */
  directory?: string;
  onNavigate: (page: Page) => void;
  onStartInChat: (prompt: string) => void;
}

export function PluginsPage({ selectedConnectors, onSelectConnectors, busy, directory, onNavigate, onStartInChat }: PluginsPageProps) {
  const [plugins, setPlugins] = useState(PRESETS);
  const [connectors, setConnectors] = useState<ConnectorView[]>();
  const [skills, setSkills] = useState<SkillView[]>();
  const [view, setView] = useState<'browse' | 'added' | 'servers' | 'custom'>('browse');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string>();
  const [pending, setPending] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const selected = useRef(selectedConnectors);
  selected.current = selectedConnectors;

  const refresh = useCallback(async () => {
    const [bundles, skillList] = await Promise.all([api.listPluginBundles(), api.listSkills()]);
    setPlugins(bundles);
    setSkills(skillList);
  }, []);
  useEffect(() => {
    if (!nativeAvailable) return;
    refresh().catch(e => setError(errorMessage(e)));
    // This reconnects saved services, so it must not hold up the page.
    api.listConnectors().then(setConnectors).catch(e => setError(errorMessage(e)));
  }, [refresh]);

  async function run(key: string, work: () => Promise<string>) {
    setPending(key); setError(''); setNotice('');
    try { setNotice(await work()); }
    catch (e) { setError(errorMessage(e)); }
    finally { setPending(''); }
  }

  /** Connect one service and let the current chat use it. */
  async function connect(id: string, token?: string) {
    const known = connectors?.find(item => item.id === id);
    const signIn = connectorInfo(id)?.auth?.type === 'dcr' && !known?.hasCredential;
    setSigningIn(signIn);
    try {
      const connected = await (signIn ? api.signInConnector(id) : api.connectConnector(id, token));
      setConnectors(current => current?.some(item => item.id === id) ? current.map(item => item.id === id ? connected : item) : [...(current ?? []), connected]);
    } finally { setSigningIn(false); }
  }
  const useInChat = (ids: string[]) => {
    const missing = ids.filter(id => !selected.current.includes(id));
    if (missing.length) onSelectConnectors([...selected.current, ...missing]);
  };

  const add = (plugin: PluginBundle) => run(plugin.id, async () => {
    await api.installPluginBundle(plugin.id);
    await refresh();
    // Public services need no account, so they are ready at once.
    const open = plugin.connectors.filter(id => !connectorInfo(id)?.auth);
    const failed: string[] = [];
    const ready: string[] = [];
    for (const id of open) {
      try { await connect(id); ready.push(id); } catch { failed.push(title(id)); }
    }
    useInChat(ready);
    if (plugin.servers?.length) {
      setOpenId(plugin.id);
      return `${plugin.name} was added. Set up its server below to finish.`;
    }
    if (plugin.connectors.length > open.length) {
      setOpenId(plugin.id);
      return `${plugin.name} was added. Connect your account below to finish.`;
    }
    return failed.length ? `${plugin.name} was added, but ${failed.join(' and ')} could not connect. Open the plugin to try again.` : `${plugin.name} is ready.`;
  });
  const remove = (plugin: PluginBundle) => run(plugin.id, async () => {
    await api.removePluginBundle(plugin.id);
    await refresh();
    return `${plugin.name} was removed.${plugin.connectors.length ? ' Its accounts stay connected; disconnect them under Connectors.' : ''}`;
  });

  const messages = <>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p className="plugin-notice" role="status"><Check size={14} aria-hidden="true" /> {notice}</p>}
  </>;
  const open = plugins.find(plugin => plugin.id === openId);
  if (open) {
    return <div className="settings-page plugins-page">
      <button type="button" className="plugin-back" onClick={() => { setOpenId(undefined); setNotice(''); }}><ArrowLeft size={15} aria-hidden="true" /> Plugins</button>
      <PluginDetail key={open.id} plugin={open} connectors={connectors} skills={skills} pending={pending} signingIn={signingIn} busy={busy} messages={messages} selectedConnectors={selectedConnectors}
        onAdd={() => void add(open)} onRemove={() => void remove(open)} onNavigate={onNavigate} onStartInChat={onStartInChat}
        onConnect={(id, token) => void run(id, async () => { await connect(id, token); useInChat([id]); return `${title(id)} is connected.`; })}
        directory={directory}
        onServer={item => { setConnectors(current => [...(current ?? []).filter(other => other.id !== item.id), item]); useInChat([item.id]); }}
        onUse={(id, on) => on ? useInChat([id]) : onSelectConnectors(selected.current.filter(item => item !== id))}
        onSkill={(id, active) => void run(id, async () => {
          if (active && !skills?.find(skill => skill.id === id)?.installed) await api.installSkill(id);
          await api.setSkillActive(id, active);
          await refresh();
          return `${title(id)} is ${active ? 'on' : 'off'}.`;
        })} />
    </div>;
  }

  const words = query.trim().toLowerCase();
  const added = plugins.filter(plugin => plugin.installed).length;
  const running = connectors?.filter(item => item.connected).length ?? 0;
  const visible = plugins.filter(plugin => (view !== 'added' || plugin.installed) && (view === 'added' || !category || plugin.category === category)
    && [plugin.name, plugin.description, plugin.category, ...plugin.connectors, ...plugin.skills].join(' ').toLowerCase().includes(words));
  return <div className="settings-page plugins-page">
    <div className="page-heading">
      <h1>Plugins</h1>
      <p>Give your agent new abilities. A plugin brings MCP servers, skills and rules together. They work in API threads; connected agents such as Claude Code manage their own.</p>
    </div>
    <div className="plugin-toolbar">
      <div className="plugin-views" role="tablist" aria-label="Plugins">
        {([['browse', 'Marketplace', 0], ['added', 'Added', added], ['servers', 'MCP servers', running], ['custom', 'Command tools', 0]] as const).map(([id, name, count]) =>
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}>{name}{!!count && <small>{count}</small>}</button>)}
      </div>
      {(view === 'browse' || view === 'added') && <label className="search-field"><Search size={15} aria-hidden="true" /><input type="search" aria-label="Search plugins" placeholder="Search plugins" value={query} onChange={event => setQuery(event.target.value)} /></label>}
    </div>
    {messages}
    {!nativeAvailable && <p className="catalog-notice" role="status">Open the desktop application to add plugins.</p>}
    {view === 'custom' ? <PluginSettings /> : view === 'servers' ? <McpServers connectors={connectors} directory={directory} selected={selectedConnectors} busy={busy}
      onUse={(id, on) => on ? useInChat([id]) : onSelectConnectors(selected.current.filter(item => item !== id))}
      onChange={update => setConnectors(current => update(current ?? []))} onAll={() => onNavigate('connectors')} /> : <>
      {view === 'browse' && <div className="plugin-categories" role="group" aria-label="Category">
        {['', ...new Set(plugins.map(plugin => plugin.category))].map(name => <button key={name} type="button" aria-pressed={category === name} onClick={() => setCategory(name)}>{name || 'All'}</button>)}
      </div>}
      {visible.length ? <ul className="plugin-grid">{visible.map(plugin => <li key={plugin.id}>
        <button type="button" className="plugin-card" aria-label={`About ${plugin.name}`} onClick={() => { setOpenId(plugin.id); setNotice(''); setError(''); }}>
          <PluginIcon id={plugin.id} />
          <span><strong>{plugin.name}</strong><span>{plugin.description}</span><small>{contents(plugin)}</small></span>
        </button>
        {plugin.installed
          ? <span className="plugin-added" role="img" aria-label={`${plugin.name} is added`} title="Added"><Check size={16} /></span>
          : <button type="button" className="plugin-add" aria-label={`Add ${plugin.name}`} title={`Add ${plugin.name}`} disabled={!nativeAvailable || !!pending} data-busy={pending === plugin.id} onClick={() => void add(plugin)}><Plus size={17} /></button>}
      </li>)}</ul>
        : <div className="plugin-empty"><p>{words ? `No plugins match “${query.trim()}”.` : 'You have not added any plugins yet.'}</p>
          {!words && <button type="button" className="secondary" onClick={() => setView('browse')}>Browse the marketplace</button>}</div>}
    </>}
  </div>;
}

type Tab = 'overview' | 'mcp' | 'skills' | 'rules';
function PluginDetail({ plugin, connectors, skills, pending, signingIn, busy, messages, selectedConnectors, directory, onServer, onAdd, onRemove, onConnect, onUse, onSkill, onNavigate, onStartInChat }: {
  directory?: string; onServer: (connector: ConnectorView) => void;
  plugin: PluginBundle; connectors?: ConnectorView[]; skills?: SkillView[]; pending: string; signingIn: boolean; busy: boolean; messages: React.ReactNode;
  selectedConnectors: string[]; onAdd: () => void; onRemove: () => void; onConnect: (id: string, token?: string) => void; onUse: (id: string, on: boolean) => void;
  onSkill: (id: string, active: boolean) => void; onNavigate: (page: Page) => void; onStartInChat: (prompt: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [settingUp, setSettingUp] = useState('');
  const servers = plugin.servers ?? [];
  const tabs: [Tab, string, number][] = [['overview', 'Overview', 0], ['mcp', 'MCP servers', plugin.connectors.length + servers.length], ['skills', 'Skills', plugin.skills.length], ['rules', 'Rules', plugin.rules.length]];
  const waiting = plugin.installed && connectors ? [
    ...plugin.connectors.filter(id => !connectors.find(item => item.id === id)?.connected).map(title),
    ...servers.filter(server => !ownServer(server.name, connectors)?.connected).map(server => server.name),
  ] : [];
  const locked = !nativeAvailable || !!pending;
  return <>
    <header className="plugin-head">
      <PluginIcon id={plugin.id} size={24} />
      <div><h1>{plugin.name}</h1><p>{plugin.description}</p></div>
      {plugin.installed
        ? <button type="button" className="secondary" disabled={locked} onClick={onRemove}>{pending === plugin.id ? 'Working…' : 'Remove'}</button>
        : <button type="button" className="primary" disabled={locked} onClick={onAdd}><Plus size={15} aria-hidden="true" /> {pending === plugin.id ? 'Adding…' : 'Add plugin'}</button>}
    </header>
    {messages}
    {!!waiting.length && tab !== 'mcp' && <p className="plugin-setup"><Plug size={15} aria-hidden="true" /><span>{waiting.join(' and ')} {waiting.length === 1 ? 'is' : 'are'} not connected yet.</span>
      <button type="button" className="secondary" onClick={() => setTab('mcp')}>Set up</button></p>}
    <div className="plugin-views" role="tablist" aria-label={plugin.name}>
      {tabs.filter(([id, , count]) => id === 'overview' || count).map(([id, name, count]) =>
        <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{name}{!!count && <small>{count}</small>}</button>)}
    </div>

    {tab === 'overview' && <div className="plugin-overview">
      <p>{plugin.overview}</p>
      <ul className="plugin-includes">
        {plugin.connectors.map(id => <li key={'m' + id}><Plug size={15} aria-hidden="true" /><span><strong>{title(id)}</strong> {connectorInfo(id)?.description}</span></li>)}
        {servers.map(server => <li key={'l' + server.name}><Plug size={15} aria-hidden="true" /><span><strong>{server.name}</strong> {server.note}</span></li>)}
        {plugin.skills.map(id => <li key={'s' + id}><BookOpen size={15} aria-hidden="true" /><span><strong>{title(id)}</strong> {skillInfo(id)?.description}</span></li>)}
        {plugin.rules.map(rule => <li key={'r' + rule.name}><ScrollText size={15} aria-hidden="true" /><span><strong>{rule.name}</strong> Guidance the agent follows in every API thread.</span></li>)}
      </ul>
      {!!plugin.prompts.length && <><h2>Try asking</h2>
        <div className="plugin-prompts">{plugin.prompts.map(prompt => <button key={prompt} type="button" onClick={() => onStartInChat(prompt)}>{prompt}</button>)}</div></>}
    </div>}

    {tab === 'mcp' && <div className="plugin-panel">{plugin.connectors.map(id => {
      const item = connectors?.find(connector => connector.id === id);
      const info = connectorInfo(id);
      const auth = info?.auth?.type;
      const needsToken = auth === 'header' && !item?.hasCredential;
      return <section key={id} className="plugin-item">
        <header>
          <div><h2>{title(id)}</h2><p>{info?.description}</p></div>
          <span className="plugin-status" data-on={!!item?.connected}>{!nativeAvailable ? 'Desktop app only' : !connectors ? 'Checking…' : item?.connected ? 'Connected' : 'Not connected'}</span>
        </header>
        {item?.connectionError && <p className="settings-error">Could not reconnect: {item.connectionError}</p>}
        {!item?.connected && <form onSubmit={event => { event.preventDefault(); onConnect(id, tokens[id]?.trim() || undefined); setTokens(current => ({ ...current, [id]: '' })); }}>
          {needsToken && <input type="password" autoComplete="off" aria-label={`${title(id)} API token`} placeholder="API token" value={tokens[id] ?? ''} onChange={event => setTokens(current => ({ ...current, [id]: event.target.value }))} />}
          <button className="primary" disabled={locked || !plugin.installed || !connectors || (needsToken && !tokens[id]?.trim())}>
            {pending === id ? signingIn ? 'Waiting for sign-in…' : 'Connecting…' : auth === 'dcr' && !item?.hasCredential ? 'Sign in' : 'Connect'}</button>
          {pending === id && signingIn && <button type="button" className="secondary" onClick={() => void api.cancelConnectorSignIn().catch(() => {})}>Cancel</button>}
          {!plugin.installed && <small>Add the plugin first.</small>}
        </form>}
        {item?.connected && <>
          <label className="plugin-use"><input type="checkbox" className="switch" checked={selectedConnectors.includes(id)} disabled={locked || busy} onChange={event => onUse(id, event.target.checked)} /> Use in this thread and new threads</label>
          <details><summary>{item.tools.length} {item.tools.length === 1 ? 'tool' : 'tools'}</summary><ul className="plugin-tools">{item.tools.map(tool => <li key={tool.name}><code>{tool.name}</code><span>{tool.description}</span></li>)}</ul></details>
        </>}
      </section>;
    })}
      {servers.map(server => {
        const item = ownServer(server.name, connectors);
        if (settingUp === server.name) return <AddMcpServer key={server.name} initial={{ drafts: [draftOf(server)], note: server.note }} directory={directory} onAdded={onServer} onCancel={() => setSettingUp('')} />;
        return <section key={server.name} className="plugin-item">
          <header>
            <div><h2>{server.name}</h2><p>{server.note}</p></div>
            <span className="plugin-status" data-on={!!item?.connected}>{!nativeAvailable ? 'Desktop app only' : !connectors ? 'Checking…' : item?.connected ? 'Connected' : 'Not connected'}</span>
          </header>
          {item?.connected
            ? <label className="plugin-use"><input type="checkbox" className="switch" checked={selectedConnectors.includes(item.id)} disabled={locked || busy} onChange={event => onUse(item.id, event.target.checked)} /> Use in this thread and new threads</label>
            : <form onSubmit={event => { event.preventDefault(); if (item) onConnect(item.id); else setSettingUp(server.name); }}>
              <button className="primary" disabled={locked || !plugin.installed || !connectors}>{item ? pending === item.id ? 'Connecting…' : 'Connect' : 'Set up'}</button>
              {!plugin.installed && <small>Add the plugin first.</small>}
            </form>}
        </section>;
      })}
      <p className="plugin-foot">Credentials are encrypted on this device. <button type="button" onClick={() => onNavigate('connectors')}>Manage all connectors</button></p>
    </div>}

    {tab === 'skills' && <div className="plugin-panel">{plugin.skills.map(id => {
      const skill = skills?.find(item => item.id === id);
      return <section key={id} className="plugin-item">
        <header>
          <div><h2>{title(id)}</h2><p>{skillInfo(id)?.description}</p></div>
          <input type="checkbox" className="switch" aria-label={`Use ${title(id)}`} checked={!!skill?.active} disabled={locked || !plugin.installed} onChange={event => onSkill(id, event.target.checked)} />
        </header>
        {skill?.installed && <SkillText id={id} />}
      </section>;
    })}
      <p className="plugin-foot">Skill files are checked against pinned sources. <button type="button" onClick={() => onNavigate('skills')}>Manage all skills</button></p>
    </div>}

    {tab === 'rules' && <div className="plugin-panel">{plugin.rules.map(rule => <section key={rule.name} className="plugin-item">
      <header><div><h2>{rule.name}</h2></div><span className="plugin-status" data-on={plugin.installed}>{plugin.installed ? 'Active' : 'Not active'}</span></header>
      <MarkdownView content={rule.content} />
    </section>)}
      <p className="plugin-foot">Rules guide the agent. They never give it extra permissions.</p>
    </div>}
  </>;
}

function SkillText({ id }: { id: string }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  return <details onToggle={event => {
    if (!event.currentTarget.open || text !== undefined) return;
    setError('');
    api.readSkillFile(id, 'SKILL.md').then(setText).catch(e => setError(errorMessage(e)));
  }}>
    <summary>Read instructions</summary>
    {error ? <p className="settings-error">{error}</p> : text === undefined ? <p>Loading…</p>
      : <div className="plugin-skill-text"><MarkdownView content={text.replace(/^---\n[\s\S]*?\n---\n/, '')} allowImages={false} /></div>}
  </details>;
}
