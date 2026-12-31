import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { AccessMode, ConnectorView, ToolSelection } from '../lib/types';
import { PermissionSelector } from './PermissionSelector';

const connectorName = (item: ConnectorView) => (item.name ?? (item.authType === 'local' ? item.description : item.id));
const workspaceName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
const WORKSPACE_TOOL_COUNT = 28;

interface ToolsSettingsProps {
  selected: string[]; onChange: (ids: string[]) => void;
  selectedTools?: ToolSelection[]; onToolsChange?: (tools: ToolSelection[]) => void;
  accessMode?: AccessMode; onAccessModeChange?: (mode: AccessMode) => void;
  preset?: string; onPresetChange?: (preset: string) => void;
  busy: boolean; loading?: boolean; saving?: boolean;
  scopeLabel?: string; onBack?: () => void;
  onNavigate?: (page: 'connectors' | 'execution' | 'skills' | 'browser-use') => void;
  onChooseWorkspace?: (path: string) => Promise<string>;
}

export function ToolsSettings({ scopeLabel, onBack, selected, onChange, selectedTools = [], onToolsChange, accessMode = 'ask', onAccessModeChange, preset = 'standard', onPresetChange, busy, loading = false, saving = false, onNavigate, onChooseWorkspace }: ToolsSettingsProps) {
  const [items, setItems] = useState<ConnectorView[]>([]);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [workspace, setWorkspace] = useState('');
  const [automation, setAutomation] = useState({ browserEnabled: false, computerEnabled: false });
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  useEffect(() => {
    if (!nativeAvailable) { setPending(false); return; }
    let disposed = false;
    let remaining = 3;
    const settle = () => { remaining -= 1; if (remaining === 0 && !disposed) setPending(false); };
    const fail = (e: unknown) => { if (!disposed) setError(current => current || errorMessage(e)); };
    if (api.getAutomationConfig) api.getAutomationConfig().then(value => { if (!disposed) setAutomation(value); }).catch(fail);
    api.listConnectors().then(value => { if (!disposed) setItems(value); }).catch(fail).finally(settle);
    api.listSkills().then(value => { if (!disposed) setActiveSkills(value.filter(item => item.active).map(item => item.id)); }).catch(fail).finally(settle);
    api.getWorkspace().then(value => { if (!disposed) setWorkspace(value.path); }).catch(fail).finally(settle);
    return () => { disposed = true; };
  }, []);
  const connectedItems = items.filter(item => item.connected);
  const toolCount = (selected.includes('__browser') ? 11 : 0) + selectedTools.length + (selected.includes('__workspace') ? WORKSPACE_TOOL_COUNT : 0) + (selected.includes('__execution') ? 1 : 0) + (selected.includes('__daytona') ? 1 : 0) + (activeSkills.length ? 1 : 0);
  /** Plugins and added servers are used as a whole. */
  const servers = selected.filter(id => !id.startsWith('__'));
  const workspaceMissing = !pending && !workspace;
  const toolUnavailable = (tool: ToolSelection) => !pending && !connectedItems.some(item => item.id === tool.connectorId && item.tools.some(available => available.name === tool.toolName));
  const unavailableCount = (selected.includes('__workspace') && workspaceMissing ? 1 : 0)
    + (selected.includes('__execution') && workspaceMissing ? 1 : 0)
    + (selected.includes('__daytona') ? 1 : 0)
    + (selected.includes('__computer') ? 1 : 0)
    + (selected.includes('__browser') && !automation.browserEnabled ? 1 : 0)
    + (pending ? 0 : servers.filter(id => !connectedItems.some(item => item.id === id)).length)
    + selectedTools.filter(toolUnavailable).length;
  const selectionSummary = [
    selected.length ? `${selected.length} ${selected.length === 1 ? 'source' : 'sources'}` : '',
    selectedTools.length ? `${selectedTools.length} connector ${selectedTools.length === 1 ? 'tool' : 'tools'}` : '',
  ].filter(Boolean).join(' · ');
  const summary = loading ? 'Tools · Loading…' : selectionSummary ? `Tools · ${selectionSummary}` : 'Tools · No sources selected';
  const summaryDetails = `${unavailableCount ? ` · ${unavailableCount} unavailable` : ''}${activeSkills.length ? ` · ${activeSkills.length} active skills` : ''}${saving ? ' · Saving…' : ''}`;
  async function chooseWorkspace() {
    setChoosing(true); setError('');
    try { const path = await open({ directory: true, multiple: false, title: 'Choose workspace folder' }); if (typeof path === 'string') { const nextPath = onChooseWorkspace ? await onChooseWorkspace(path) : (await api.setWorkspace(path), path); setWorkspace(nextPath); } }
    catch (e) { setError(errorMessage(e)); }
    finally { setChoosing(false); }
  }
  return <div className="settings-page tools-settings">
    <div className="page-heading"><h1>Tools</h1><p>Choose what your assistant can use to work with files and run code.</p></div>
    <div className="tools-scope"><div><strong>{scopeLabel ? `Editing tools for: ${scopeLabel}` : 'Tools for your next thread'}</strong><p>Changes save automatically and become the defaults for new threads. Other existing threads keep their own choices.</p></div>{onBack && <button type="button" className="secondary" onClick={onBack}>Back to thread</button>}</div>
    <p className="tools-summary" aria-live="polite">{summary}{summaryDetails}</p>{toolCount > 0 && <p className="preference-footnote">{toolCount} selected source tools. A thread can use up to 64, including built-in ones.</p>}
    {unavailableCount > 0 && <p className="tool-unavailable">Remove unavailable selections below or complete their setup before sending a message.</p>}
    <section className="preference-section" aria-labelledby="tools-workspace-heading">
      <div className="preference-section-heading"><h2 id="tools-workspace-heading">Workspace</h2><p>Choose a folder, then enable file access.</p></div>
      <div className="preference-group">
        <div className="preference-row preference-toggle">
          <div className="preference-copy"><span className="preference-title">Workspace files</span><span className="preference-desc">Read, search, and edit files in the workspace folder.</span></div>
          <input type="checkbox" className="switch" aria-label="Workspace files" checked={selected.includes('__workspace')} disabled={busy || pending || (!selected.includes('__workspace') && (!workspace || toolCount + WORKSPACE_TOOL_COUNT > 64))} onChange={event => onChange(event.target.checked ? [...selected, '__workspace'] : selected.filter(id => id !== '__workspace'))} />
        </div>
        <div className="preference-row">
          <div className="preference-copy"><span className="preference-title">Folder</span>
            {workspace ? <div className="workspace-choice"><strong>{workspaceName(workspace)}</strong><details className="workspace-path"><summary>Full path</summary><code>{workspace}</code></details></div>
              : <span className="preference-desc">{pending ? 'Checking for a workspace folder…' : 'Choose a folder to let the assistant read and edit files there.'}</span>}
          </div>
          <button type="button" className="secondary" disabled={!nativeAvailable || busy || choosing} onClick={() => void chooseWorkspace()}>{choosing ? 'Choosing…' : workspace ? 'Change folder' : 'Choose folder'}</button>
        </div>
      </div>
    </section>
    <section className="preference-section" aria-labelledby="tools-execution-heading">
      <div className="preference-section-heading"><h2 id="tools-execution-heading">Code execution</h2><p>Local code runs unsandboxed, with this account’s files and network.</p></div>
      <div className="preference-group">
        <div className="preference-row preference-toggle">
          <div className="preference-copy"><span className="preference-title">Local code</span><span className="preference-desc">Unsandboxed · {accessMode === 'fullAccess' ? 'follows tool approval settings' : 'approval required'}</span></div>
          <input type="checkbox" className="switch" aria-label="Local code" checked={selected.includes('__execution')} disabled={busy || pending || (!selected.includes('__execution') && (!workspace || toolCount >= 64))} onChange={event => onChange(event.target.checked ? [...selected, '__execution'] : selected.filter(id => id !== '__execution'))} />
        </div>
        {selected.includes('__execution') && workspaceMissing && <div className="settings-note"><p className="tool-unavailable" role="status">Selected but unavailable: choose a workspace folder above.</p></div>}
        {selected.includes('__daytona') && (
          <>
            <div className="preference-row preference-toggle">
              <div className="preference-copy"><span className="preference-title">Daytona cloud code</span><span className="preference-desc">Unavailable in this build. Uncheck to remove from this thread.</span></div>
              <input type="checkbox" className="switch" aria-label="Daytona cloud code" checked onChange={() => onChange(selected.filter(id => id !== '__daytona'))} disabled={busy || pending} />
            </div>
            <div className="settings-note"><p className="tool-unavailable">This thread still has cloud execution selected. Uncheck it; historical records stay readable.</p></div>
          </>
        )}
      </div>
    </section>
    <section className="preference-section" aria-labelledby="tools-automation-heading">
      <div className="preference-section-heading"><h2 id="tools-automation-heading">Browser automation</h2><p>Browser actions and screenshots ask for approval unless Full access is selected.</p></div>
      <div className="preference-group">
        <div className="preference-row preference-toggle">
          <div className="preference-copy"><span className="preference-title">Browser use</span><span className="preference-desc">{automation.browserEnabled ? '11 tools' : 'Set up in Browser settings'}</span></div>
          <input type="checkbox" className="switch" aria-label="Browser use" checked={selected.includes('__browser')} disabled={busy || pending || (!selected.includes('__browser') && (!automation.browserEnabled || ['chat', 'minimal'].includes(preset) || toolCount + 11 > 64))} onChange={event => onChange(event.target.checked ? [...selected, '__browser'] : selected.filter(source => source !== '__browser'))} />
        </div>
        {selected.includes('__computer') && (
          <div className="preference-row preference-toggle">
            <div className="preference-copy"><span className="preference-title">Computer use</span><span className="preference-desc">Not enabled in this build. Uncheck to remove from this thread.</span></div>
            <input type="checkbox" className="switch" aria-label="Computer use" checked disabled={busy || pending} onChange={() => onChange(selected.filter(source => source !== '__computer'))} />
          </div>
        )}
        <button type="button" className="preference-row preference-nav" aria-labelledby="tools-browser-nav" onClick={() => onNavigate?.('browser-use')} disabled={busy}>
          <span className="preference-copy"><span className="preference-title" id="tools-browser-nav">Configure browser use</span></span>
          <ChevronRight size={17} className="preference-nav-chevron" />
        </button>
        {['chat', 'minimal'].includes(preset) && <div className="settings-note"><p>Choose Standard, Research, or Coding to use browser automation.</p></div>}
      </div>
    </section>
    <section className="preference-section" aria-labelledby="tools-preset-heading">
      <div className="preference-section-heading"><h2 id="tools-preset-heading">Tool profile preset</h2><p>Choose which tools LM Code offers API models. Connected agents use their own tools and permissions.</p></div>
      <div className="preference-group" role="radiogroup" aria-label="Tool preset">
        {[
          { id: 'standard', name: 'Standard', desc: 'Lean local toolset for general assistance' },
          { id: 'chat', name: 'Chat', desc: 'Conversational assistant with minimal tool surface' },
          { id: 'research', name: 'Research', desc: 'Live search and fetch tools' },
          { id: 'coding', name: 'Coding', desc: 'Code editing, shell execution, and verification tools' },
          { id: 'minimal', name: 'Minimal', desc: 'Persistent shell and file editing for lightweight runs' },
          { id: 'creator', name: 'Creator', desc: 'Workflows, subagents, and plugin authoring tools' },
        ].map(p => (
          <label key={p.id} className="preference-row preference-radio">
            <input
              type="radio"
              name="tool-preset"
              value={p.id}
              checked={preset === p.id}
              disabled={busy || !onPresetChange}
              onChange={() => onPresetChange?.(p.id)}
            />
            <span className="preference-copy"><span className="preference-title">{p.name}</span><span className="preference-desc">{p.desc}</span></span>
          </label>
        ))}
      </div>
    </section>
    <section className="preference-section" aria-labelledby="tools-permissions-heading">
      <div className="preference-section-heading"><h2 id="tools-permissions-heading">Permissions</h2><p>When the assistant should ask before using a tool.</p></div>
      <div className="preference-group overflow-visible">
        <div className="preference-row">
          <div className="preference-copy"><span className="preference-title">Permission mode</span><span className="preference-desc">Ask stays ask — the model cannot grant access.</span></div>
          <PermissionSelector accessMode={accessMode} onAccessModeChange={onAccessModeChange} busy={busy} nativeAvailable={nativeAvailable} />
        </div>
        <div className="settings-note"><p>Public web read, workspace read/write, local code, and shell are separate. Offline mode turns off external retrieval without making shell or local MCP network-isolated.</p></div>
      </div>
    </section>
    {selectedTools.length + servers.length > 0 && <section className="preference-section" aria-labelledby="tools-connectors-heading"><div className="preference-section-heading"><h2 id="tools-connectors-heading">Selected connector tools</h2></div>
      <div className="preference-group">
        {servers.map(id => {
          const item = items.find(value => value.id === id);
          const name = item ? connectorName(item) : id;
          return <div className="preference-row" key={id}>
            <div className="preference-copy"><span className="preference-title">{name} · {item?.connected ? `All ${item.tools.length} tools` : 'Not connected'}</span></div>
            <button type="button" className="secondary" aria-label={`Remove ${name}`} disabled={busy} onClick={() => onChange(selected.filter(value => value !== id))}>Remove</button>
          </div>;
        })}
        {selectedTools.map(tool => <div className="preference-row" key={`${tool.connectorId}:${tool.toolName}`}>
          <div className="preference-copy"><span className="preference-title">{tool.connectorId} · {tool.toolName}{toolUnavailable(tool) ? ' · Not connected' : ''}</span></div>
          <button type="button" className="secondary" aria-label={`Remove ${tool.connectorId} · ${tool.toolName}`} disabled={busy || !onToolsChange} onClick={() => onToolsChange?.(selectedTools.filter(item => item.connectorId !== tool.connectorId || item.toolName !== tool.toolName))}>Remove</button>
        </div>)}
        {onNavigate && <button type="button" className="preference-row preference-nav" aria-labelledby="tools-open-connectors" onClick={() => onNavigate('connectors')}>
          <span className="preference-copy"><span className="preference-title" id="tools-open-connectors">Open Connectors</span></span>
          <ChevronRight size={17} className="preference-nav-chevron" />
        </button>}
      </div>
    </section>}
    {activeSkills.length > 0 && <p className="preference-footnote">Active skills: {activeSkills.join(', ')}. One tool enables reading their package files. Deactivate skills in Skills to remove it.</p>}
    <section className="preference-section" aria-labelledby="tools-services-heading"><div className="preference-section-heading"><h2 id="tools-services-heading">Connected services</h2></div>
      <div className="preference-group">
        <div className="settings-note"><p>{connectedItems.length ? `Connected: ${connectedItems.map(item => connectorName(item)).join(', ')}.` : 'No services connected yet.'} Add or reconnect services in Connectors.</p></div>
        {onNavigate && <button type="button" className="preference-row preference-nav" aria-labelledby="tools-manage-connectors" onClick={() => onNavigate('connectors')}>
          <span className="preference-copy"><span className="preference-title" id="tools-manage-connectors">Manage connectors</span></span>
          <ChevronRight size={17} className="preference-nav-chevron" />
        </button>}
      </div>
    </section>
    {error && <p role="alert" className="error-banner">{error}</p>}
  </div>;
}
