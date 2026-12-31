import { useEffect, useMemo, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, ExternalLink, Search } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { ProviderDriverKind, ProviderHubSnapshot, RegistryAgent } from '../../lib/types';
import { ProviderIcon } from './ProviderIcon';

const STARTS: Record<string, string> = { npx: 'Runs through npx', uvx: 'Runs through uvx', download: 'Downloaded from' };

function stage(phase: string | undefined, percent: number | null | undefined) {
  switch (phase) {
    case 'download': return percent == null ? 'Downloading…' : `Downloading ${percent}%`;
    case 'package': return 'Downloading the package…';
    case 'unpack': return 'Unpacking…';
    case 'connect': return 'Connecting…';
    default: return 'Starting…';
  }
}

/** The public list of ACP agents, to add one as an account. */
export function AgentRegistry({ onBack, onBusy, onUseBuiltIn, onInstalled }: {
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  onUseBuiltIn: (driver: ProviderDriverKind) => void;
  onInstalled: (snapshot: ProviderHubSnapshot, agent: RegistryAgent, updated?: string) => void;
}) {
  const [agents, setAgents] = useState<RegistryAgent[]>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [work, setWork] = useState<{ id: string; agent: string; phase?: string; percent?: number | null }>();
  const running = useRef('');

  async function load() {
    setError('');
    try { setAgents(await api.acpRegistryAgents()); }
    catch (e) { setError(errorMessage(e)); }
  }
  useEffect(() => {
    void load();
    let active = true;
    let stop: (() => void) | undefined;
    void api.onAcpRegistryProgress(event => {
      if (event.id === running.current) setWork(now => now && { ...now, phase: event.phase, percent: event.percent });
    }).then(unlisten => { if (active) stop = unlisten; else unlisten(); });
    return () => { active = false; stop?.(); };
  }, []);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return agents?.filter(agent => {
      const text = `${agent.name} ${agent.id} ${agent.description}`.toLowerCase();
      return words.every(word => text.includes(word));
    });
  }, [agents, query]);

  async function install(agent: RegistryAgent, account?: string) {
    const id = crypto.randomUUID();
    running.current = id;
    setWork({ id, agent: agent.id });
    setError('');
    onBusy(true);
    try {
      onInstalled(await api.acpRegistryInstall(id, agent.id, account), agent, account);
    } catch (e) {
      const message = errorMessage(e);
      if (message !== 'Cancelled.') setError(message);
    } finally {
      running.current = '';
      setWork(undefined);
      onBusy(false);
    }
  }

  return <div className="ph-registry">
    <button type="button" className="ph-registry-back" disabled={!!work} onClick={onBack}><ArrowLeft size={14} /> All agents</button>
    <p className="ph-field-desc">
      Agents from the public ACP registry. Their makers publish them, not LM Code. An agent runs on this computer with your permissions, so add only ones you trust.
    </p>
    <label className="ph-registry-search">
      <Search size={14} aria-hidden="true" />
      <input type="search" aria-label="Search the agent registry" placeholder="Search agents" value={query} autoFocus spellCheck={false}
        onChange={e => setQuery(e.target.value)} />
    </label>
    {error && <div className="error-banner" role="alert">
      <span>{error}</span>
      {!agents && <button type="button" className="secondary t3-compact-btn" onClick={() => void load()}>Retry</button>}
    </div>}
    {!agents && !error && <p className="ph-field-desc" role="status">Loading the list…</p>}
    {shown?.length === 0 && <p className="ph-field-desc" role="status">No agent matches this search.</p>}
    <ul className="ph-registry-list" aria-label="Agents in the registry">
      {shown?.map(agent => {
        const busy = work?.agent === agent.id;
        const old = agent.accounts.find(account => account.version !== agent.version);
        return <li key={agent.id} className="ph-registry-row">
          <ProviderIcon driver={agent.builtIn ?? 'acp'} size={18} />
          <div className="ph-registry-copy">
            <strong>{agent.name} <span>{agent.version}</span></strong>
            {agent.description && <span>{agent.description}</span>}
            <small>
              {agent.builtIn ? 'LM Code has its own connection for this agent.'
                : agent.problem ?? `${STARTS[agent.runner] ?? ''}${agent.runner === 'download' ? ` ${agent.from}` : ''}`}
              {!agent.builtIn && !agent.problem && !agent.checked && ' · No checksum, so the download cannot be verified'}
              {agent.license && ` · ${agent.license}`}
            </small>
          </div>
          <div className="ph-registry-actions">
            {agent.website && <button type="button" className="icon-button" aria-label={`Open the website of ${agent.name}`} title={agent.website}
              onClick={() => void openUrl(agent.website!)}><ExternalLink size={14} /></button>}
            {busy ? <>
              <span role="status">{stage(work.phase, work.percent)}</span>
              <button type="button" className="secondary t3-compact-btn" onClick={() => void api.acpRegistryCancel(work.id)}>Cancel</button>
            </> : agent.builtIn
              ? <button type="button" className="secondary t3-compact-btn" disabled={!!work} onClick={() => onUseBuiltIn(agent.builtIn!)}>Use built-in</button>
              : <>
                {old && !agent.problem && <button type="button" className="primary t3-compact-btn" disabled={!!work}
                  title={`${old.name} uses ${old.version}`} onClick={() => void install(agent, old.id)}>Update</button>}
                <button type="button" className="secondary t3-compact-btn" disabled={!!work || !!agent.problem}
                  aria-label={`${agent.accounts.length ? 'Add another account for' : 'Add'} ${agent.name}`}
                  onClick={() => void install(agent)}>{agent.accounts.length ? 'Add another' : 'Add'}</button>
              </>}
          </div>
        </li>;
      })}
    </ul>
  </div>;
}
