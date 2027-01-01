import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
// Written by scripts/licenses.mjs. It lists what the installed app contains.
import list from '../licenses.json';

const SHOWN = 400;

export function Licenses() {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase();
  const found = useMemo(() => (list as [name: string, version: string, license: string][]).filter(item => !words || `${item[0]} ${item[2]}`.toLowerCase().includes(words)), [words]);
  return <div className="licenses">
    <label><Search size={13} aria-hidden="true" /><input type="search" aria-label="Find a package or license" placeholder={`Find in ${list.length} packages`} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <ul>{found.slice(0, SHOWN).map(([name, version, license]) => <li key={`${name}@${version}`}><span>{name}</span><span>{version}</span><span>{license}</span></li>)}
      {found.length > SHOWN && <li><span>and {found.length - SHOWN} more. Search to find them.</span></li>}
      {!found.length && <li><span>Nothing matches.</span></li>}</ul>
  </div>;
}
