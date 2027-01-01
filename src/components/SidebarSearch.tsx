import { useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { historyTitle } from '../lib/threadTitle';
import {
  hasFilters, loadSavedSearches, NO_FILTERS, sameSearch, SINCE_WINDOWS, storeSavedSearches, withSearch,
  type SavedSearch, type SearchFilters as Filters,
} from '../lib/savedSearches';
import type { Hit, Project } from '../lib/types';
import { OptionSelect } from './ui/OptionSelect';

export function highlightMatch(text: string, pattern: RegExp | null) {
  const match = pattern?.exec(text);
  return match ? <>{text.slice(0, match.index)}<mark>{match[0]}</mark>{text.slice(match.index + match[0].length)}</> : text;
}

const ROLE_NAMES: Record<string, string> = { user: 'Prompts', assistant: 'Replies', tool: 'Tools' };
const DATE = 'date';

/** A saved value may name a project or model that is gone. Keep it visible. */
const known = (value: string, options: readonly string[]) => !value || options.includes(value);

export function SearchFilters({ filters, onChange, projects, models }: {
  filters: Filters; onChange: (filters: Filters) => void; projects: Project[]; models: string[];
}) {
  const [pickingDate, setPickingDate] = useState(false);
  const set = (change: Partial<Filters>) => onChange({ ...filters, ...change });
  const inWindow = SINCE_WINDOWS.some(([value]) => value === filters.since);
  const byDate = !inWindow && (Boolean(filters.since) || pickingDate);
  return <>
    <div className="history-filters">
      <OptionSelect label="Search project" value={filters.project} onChange={e => set({ project: e })}>
        <option value="">All projects</option>
        {!known(filters.project, projects.map(p => p.id)) && <option value={filters.project}>Removed project</option>}
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </OptionSelect>
      <OptionSelect label="Message type" value={filters.role} onChange={e => set({ role: e })}>
        <option value="">All messages</option>
        {Object.entries(ROLE_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </OptionSelect>
    </div>
    <details className="history-advanced">
      <summary>More filters{filters.since || filters.model ? ' · Active' : ''}</summary>
      <label className="history-filter-row"><span>Thread model</span><OptionSelect label="Thread model" value={filters.model} onChange={e => set({ model: e })}>
        <option value="">All models</option>
        {!known(filters.model, models) && <option value={filters.model}>{filters.model}</option>}
        {models.map(id => <option key={id} value={id}>{id}</option>)}
      </OptionSelect></label>
      <label className="history-filter-row"><span>Updated</span><OptionSelect label="Updated" value={byDate ? DATE : filters.since} onChange={e => {
        const value = e;
        setPickingDate(value === DATE);
        set({ since: value === DATE ? '' : value });
      }}>
        <option value="">Any time</option>
        {SINCE_WINDOWS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        <option value={DATE}>Since a date…</option>
      </OptionSelect></label>
      {byDate && <label>Updated since<input type="date" value={filters.since} onChange={e => set({ since: e.target.value })} /></label>}
      <button type="button" className="secondary" disabled={!hasFilters(filters)} onClick={() => { setPickingDate(false); onChange(NO_FILTERS); }}>Reset search filters</button>
    </details>
  </>;
}

/** What a saved search looks for, for people who no longer remember the name. */
function describe(search: SavedSearch, projects: Project[]) {
  return [
    search.query && `“${search.query}”`,
    search.project && (projects.find(p => p.id === search.project)?.name ?? 'Removed project'),
    ROLE_NAMES[search.role], search.model,
    search.since && (SINCE_WINDOWS.find(([value]) => value === search.since)?.[1] ?? `Since ${search.since}`),
  ].filter(Boolean).join(' · ');
}

export function SavedSearches({ current, projects, onApply }: {
  current: Filters & { query: string }; projects: Project[]; onApply: (search: SavedSearch) => void;
}) {
  const [saved, setSaved] = useState(loadSavedSearches);
  const [name, setName] = useState<string>();
  const [error, setError] = useState('');
  const savable = (Boolean(current.query) || hasFilters(current)) && !saved.some(search => sameSearch(search, current));
  function store(next: () => SavedSearch[]) {
    setError('');
    try {
      const rows = next();
      storeSavedSearches(rows);
      setSaved(rows);
      setName(undefined);
    } catch (e) { setError((e as Error).message); }
  }
  if (!saved.length && !savable) return null;
  const replaces = name !== undefined && saved.some(search => search.name.toLowerCase() === name.trim().toLowerCase());
  return <div className="saved-searches" role="group" aria-label="Saved searches">
    {saved.map(search => <span className="saved-search" key={search.id}>
      <button type="button" aria-pressed={sameSearch(search, current)} title={describe(search, projects)} onClick={() => onApply(search)}>{search.name}</button>
      <button type="button" className="icon-button" aria-label={`Remove saved search ${search.name}`} title="Remove" onClick={() => store(() => saved.filter(item => item !== search))}><X size={11} /></button>
    </span>)}
    {savable && name === undefined && <button type="button" className="saved-search-add" onClick={() => setName(current.query.slice(0, 60))}>Save search</button>}
    {savable && name !== undefined && <form onSubmit={event => {
      event.preventDefault();
      if (name.trim()) store(() => withSearch(saved, { ...current, name }));
    }}>
      <input autoFocus aria-label="Saved search name" placeholder="Name" maxLength={60} value={name} onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setName(undefined); } }} />
      <button type="submit" className="secondary" disabled={!name.trim()}>{replaces ? 'Replace' : 'Save'}</button>
    </form>}
    {error && <p role="alert" className="sidebar-error">{error}</p>}
  </div>;
}

/** Threads found by title and messages found by text are different things, so
 * they are never added up. `more` means the count of messages is not final. */
export function searchSummary(threads: number, messages: number, more: boolean) {
  const count = (value: number, noun: string, open = false) => `${value}${open ? '+' : ''} ${noun}${value === 1 && !open ? '' : 's'}`;
  return [threads > 0 && count(threads, 'thread'), messages > 0 && count(messages, 'matching message', more)].filter(Boolean).join(' · ');
}

export function SearchHits({ hits, pattern, activeId, disabled, onOpen }: {
  hits: Hit[]; pattern: RegExp | null; activeId: string | null; disabled: boolean; onOpen: (hit: Hit) => void;
}) {
  if (!hits.length) return null;
  return <div className="search-hits-group">
    <div className="search-hits-heading"><small>Matching messages</small></div>
    {hits.map(hit => (
      <button
        key={`${hit.conversationId}-${hit.messageId}`}
        className={`search-hit-item ${activeId === hit.conversationId ? 'active-conversation' : ''}`}
        disabled={disabled}
        onClick={() => onOpen(hit)}
        title={`${historyTitle(hit.conversationTitle)}: ${hit.excerpt}`}
      >
        <div className="hit-title">
          <MessageCircle size={12} />
          <strong>{historyTitle(hit.conversationTitle)}</strong>
        </div>
        <div className="hit-excerpt">{highlightMatch(hit.excerpt, pattern)}</div>
      </button>
    ))}
  </div>;
}
