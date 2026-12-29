import { useState } from 'react';
import { errorMessage } from '../lib/api';
import type { ProjectActionItem } from '../lib/projectSettings';
import { readRepositoryActions, type RepositoryAction } from '../lib/repositoryActions';

/** Copies chosen commands into this app. A later change in the repository has to be imported again. */
export function ImportActions({ root, actions, onImport }: {
  root: string; actions: ProjectActionItem[]; onImport: (chosen: RepositoryAction[]) => void;
}) {
  const [found, setFound] = useState<RepositoryAction[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  const key = (action: RepositoryAction) => action.source + ' ' + action.name;
  async function load() {
    setError('');
    try { setFound(await readRepositoryActions(root)); setChosen([]); }
    catch (e) { setError(errorMessage(e)); }
  }
  if (!found) return <div className="projects-row projects-row-compact">
    <button type="button" className="projects-btn" onClick={() => void load()}>Find actions in this repository</button>
    {error && <span role="alert">{error}</span>}
  </div>;
  const state = (action: RepositoryAction) => {
    const saved = actions.find(item => item.name === action.name);
    return !saved ? '' : saved.command === action.command ? 'Imported' : 'Replaces: ' + saved.command;
  };
  return <form className="projects-action-form" aria-label="Repository actions" onSubmit={event => {
    event.preventDefault();
    onImport(found.filter(action => chosen.includes(key(action))));
    setFound(undefined);
  }}>
    <p className="projects-row-desc">Check each command before importing. Imported actions run only when you select them. Scripts in package.json can change later without another import.</p>
    {!found.length && <p role="status">No actions found in lmcode.json or package.json.</p>}
    <ul className="projects-import">{found.map(action => {
      const note = state(action);
      return <li key={key(action)}><label>
        <input type="checkbox" disabled={note === 'Imported'} checked={note === 'Imported' || chosen.includes(key(action))}
          onChange={event => setChosen(event.target.checked ? [...chosen, key(action)] : chosen.filter(item => item !== key(action)))} />
        <strong>{action.name}</strong> <code>{action.command}</code> <small>{note || action.source}</small>
      </label></li>;
    })}</ul>
    <div className="projects-action-form-buttons">
      <button type="button" className="projects-btn" onClick={() => setFound(undefined)}>Cancel</button>
      <button className="projects-btn projects-btn-primary" disabled={!chosen.length}>Import selected</button>
    </div>
  </form>;
}
