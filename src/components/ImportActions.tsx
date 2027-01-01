import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/api';
import type { ProjectActionItem } from '../lib/projectSettings';
import { readRepositoryActions, type RepositoryAction } from '../lib/repositoryActions';

const key = (action: RepositoryAction) => action.source + ' ' + action.name;

/** Copies chosen commands into this app. A later change in the repository has to be imported again. */
export function ImportActions({ root, actions, onImport, onClose }: {
  root: string; actions: ProjectActionItem[]; onImport: (chosen: RepositoryAction[]) => void; onClose: () => void;
}) {
  const [found, setFound] = useState<RepositoryAction[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    void readRepositoryActions(root).then(list => { if (current) setFound(list); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, [root]);
  const state = (action: RepositoryAction) => {
    const saved = actions.find(item => item.name === action.name);
    return !saved ? '' : saved.command === action.command ? 'Imported' : 'Replaces: ' + saved.command;
  };
  return <form className="project-import" aria-label="Repository actions" onSubmit={event => { event.preventDefault(); onImport((found ?? []).filter(action => chosen.includes(key(action)))); }}>
    {error ? <p role="alert">{error}</p> : !found ? <p role="status">Looking in lmcode.json and package.json…</p>
      : !found.length ? <p role="status">No actions found in lmcode.json or package.json.</p> : <>
        <p>Check each command before you import it. It runs only when you start it, but a script in package.json can change later.</p>
        <ul>{found.map(action => {
          const note = state(action);
          return <li key={key(action)}><label>
            <input type="checkbox" disabled={note === 'Imported'} checked={note === 'Imported' || chosen.includes(key(action))}
              onChange={event => setChosen(event.target.checked ? [...chosen, key(action)] : chosen.filter(item => item !== key(action)))} />
            <strong>{action.name}</strong><code title={action.command}>{action.command}</code><small>{note || action.source}</small>
          </label></li>;
        })}</ul></>}
    <span className="project-action-buttons">
      <button type="button" className="secondary" onClick={onClose}>{found?.length ? 'Cancel' : 'Close'}</button>
      {!!found?.length && <button className="primary" disabled={!chosen.length}>Import selected</button>}
    </span>
  </form>;
}
