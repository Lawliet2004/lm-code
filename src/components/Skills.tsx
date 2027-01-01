import { ChevronDown, Download, FileText, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import catalog from '../lib/catalog.json';
import type { SkillDependencyStatus, SkillUpdateStatus, SkillView } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsSection } from '../settings/ui';
import { MarkdownView } from './MarkdownView';
import { ServiceIcon, serviceName } from './ServiceIcon';
import { Switch } from './ui/Fields';
import { MoreMenu } from './ui/Menu';
import { Select } from './ui/Select';
import './Catalog.css';

const presets: SkillView[] = catalog.skills.map(item => ({ id: item.name, description: item.description, repo: item.url.replace('https://github.com/', ''), revision: '', sourcePath: item.path, files: [], installed: false, active: false }));
interface Checked { rows: SkillDependencyStatus[]; status: SkillUpdateStatus }

export function Skills() {
  const [items, setItems] = useState(presets);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string>();
  const [checked, setChecked] = useState<Record<string, Checked>>({});
  useEffect(() => {
    if (!nativeAvailable) return;
    let current = true;
    api.listSkills().then(value => { if (current) setItems(value); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, []);
  const check = async (id: string) => {
    const [status, rows] = await Promise.all([api.skillUpdateStatus(id), api.skillDependencies(id)]);
    setChecked(current => ({ ...current, [id]: { rows: rows ?? [], status } }));
  };
  async function act(item: SkillView, kind: 'install' | 'remove' | 'activate' | 'check') {
    setPending(item.id); setError('');
    try {
      if (kind === 'install') await api.installSkill(item.id);
      if (kind === 'remove') { await api.removeSkill(item.id); setChecked(({ [item.id]: _, ...rest }) => rest); }
      if (kind === 'activate') await api.setSkillActive(item.id, !item.active);
      const next = kind === 'check' ? items : await api.listSkills();
      setItems(next);
      if (kind !== 'activate' && next.find(entry => entry.id === item.id)?.installed) await check(item.id);
      if (kind === 'install' || kind === 'check') setOpen(item.id);
    } catch (e) { setError(errorMessage(e)); }
    finally { setPending(''); }
  }
  const words = query.trim().toLowerCase();
  const found = items.filter(item => `${serviceName(item.id)} ${item.id} ${item.description}`.toLowerCase().includes(words));
  const list = (title: string, description: string, part: SkillView[]) => part.length > 0 && <SettingsSection title={title} description={description}><ul className="catalog">{part.map(item => {
    const name = serviceName(item.id), found = checked[item.id], locked = !nativeAvailable || !!pending;
    const missing = found?.rows.filter(row => !row.satisfied) ?? [];
    return <li key={item.id} data-on={item.active || undefined}>
      <div className="catalog-head"><ServiceIcon id={item.id} />
        <button type="button" className="catalog-copy" aria-expanded={open === item.id} onClick={() => { const next = open === item.id ? undefined : item.id; setOpen(next); if (next && item.installed && !checked[item.id]) void check(item.id).catch(e => setError(errorMessage(e))); }}><strong>{name}<ChevronDown size={13} aria-hidden="true" /></strong><small>{item.description}</small></button>
        <span className="catalog-tools">{item.installed ? <>
          <Switch label={`Use ${name}`} checked={item.active} disabled={locked} onChange={() => void act(item, 'activate')} />
          <MoreMenu label={`Actions for ${name}`} disabled={locked} items={[
            { label: 'Check what it needs', icon: <Search size={14} />, onPick: () => void act(item, 'check') },
            { label: found?.status.updateAvailable ? 'Update' : 'Verify the files', icon: <RefreshCw size={14} />, onPick: () => void act(item, 'install') }, null,
            { label: 'Remove', icon: <Trash2 size={14} />, danger: true, onPick: () => void act(item, 'remove') },
          ]} /></>
          : <button type="button" className="secondary" disabled={locked} aria-label={`Install ${name}`} onClick={() => void act(item, 'install')}><Download size={13} aria-hidden="true" /> {pending === item.id ? 'Installing…' : 'Install'}</button>}</span></div>
      {open === item.id && <div className="catalog-more">
        <p>From <code>{item.repo}/{item.sourcePath}</code>{item.revision && <>, version <code>{item.revision.slice(0, 10)}</code></>}. {item.installed ? 'Its files were checked against this version.' : 'Its files are checked before anything is saved, and nothing in it runs by itself.'}</p>
        {found?.status.updateAvailable && found.status.installedRevision && <p role="status">A newer version is available. Choose Update in the menu.</p>}
        {found && !found.status.intact && found.status.installedRevision && <p className="catalog-problem" role="alert">Its files were changed. Verify them to repair it. {found.status.problem}</p>}
        {found && found.rows.length > 0 && <p role="status">{missing.length ? <>It still needs: {missing.map(row => <span key={`${row.dependency.kind}:${row.dependency.name}`} className="catalog-need"><code>{row.dependency.name}</code> {row.remedy || row.dependency.detail}</span>)}</> : 'Everything it needs is here.'}</p>}
        {item.installed && <SkillFiles item={item} onError={setError} />}
      </div>}
    </li>;
  })}</ul></SettingsSection>;

  return <SettingsPage title="Skills" description="Instructions for special kinds of work. An API model reads one when the work calls for it.">
    <label className="catalog-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={event => setQuery(event.target.value)} /></label>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {list('Installed', 'Turned on for every API thread. Scripts in them still need your permission to run.', found.filter(item => item.installed))}
    {list('Available', 'From pinned versions that were looked at before.', found.filter(item => !item.installed))}
    {words && !found.length && <SettingsEmpty icon={<Search size={20} />} title={`Nothing matches “${query}”`} />}
  </SettingsPage>;
}

function SkillFiles({ item, onError }: { item: SkillView; onError: (message: string) => void }) {
  const [path, setPath] = useState('SKILL.md');
  const [text, setText] = useState<string>();
  useEffect(() => {
    let current = true;
    setText(undefined);
    void Promise.resolve(api.readSkillFile?.(item.id, path)).then(value => { if (current) setText(value ?? ''); }, e => { if (current) onError(errorMessage(e)); });
    return () => { current = false; };
  }, [item.id, path, onError]);
  const files = item.files.length ? item.files.map(file => file.path) : ['SKILL.md'];
  return <div className="catalog-file"><span><FileText size={13} aria-hidden="true" /><Select label={`Files of ${serviceName(item.id)}`} align="start" value={path} options={files.map(file => ({ value: file, label: file }))} searchable={files.length > 10} onChange={setPath} /></span>
    {text !== undefined && (path.endsWith('.md') ? <div className="catalog-text"><MarkdownView content={text.replace(/^---\n[\s\S]*?\n---\n/, '')} suppressOpenUi allowImages={false} /></div> : <pre>{text}</pre>)}</div>;
}
