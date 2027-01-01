import { Ellipsis, Keyboard, Search, TriangleAlert, X } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  bindingsFor, COMMANDS, CONDITIONS, conflicts, exportOverrides, importOverrides, isChanged, isMac, parseWhen, recordShortcut, saveOverrides, setBindings,
  shortcutLabel, shortcutProblem, useOverrides, type Binding, type Command, type Extra,
} from '../lib/keybindings';
import { useChatSettings } from '../lib/chatSettings';
import { useProjectShortcuts } from '../hooks/useProjectShortcuts';
import type { Page } from './Sidebar';
import { SettingsEmpty, SettingsPage, SettingsSection } from '../settings/ui';
import { Keys } from './ui/Keys';
import { menuKeys, Popover } from './ui/Popover';
import { Select } from './ui/Select';
import { ConfirmButton } from './ui/ConfirmButton';
import { ShortcutField } from './ui/ShortcutField';
import './KeybindingsSettings.css';

type Filter = 'all' | 'changed' | 'unassigned' | 'conflicts';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All commands' }, { value: 'changed', label: 'Changed by you' },
  { value: 'unassigned', label: 'Without a shortcut' }, { value: 'conflicts', label: 'With a conflict' },
];
const GROUPS = [...new Set(COMMANDS.map(command => command.group))];
const NOOP = () => {};

export function KeybindingsSettings({ projectPath, onNavigate }: { projectPath?: string; onNavigate?: (page: Page) => void }) {
  const overrides = useOverrides();
  const extras = useProjectShortcuts(projectPath, NOOP);
  const [query, setQuery] = useState('');
  const [recorded, setRecorded] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [listening, setListening] = useState(false);
  const [asText, setAsText] = useState(false);
  const words = useDeferredValue(query).trim().toLowerCase().split(/\s+/).filter(Boolean);

  const rows = useMemo(() => COMMANDS.map(command => {
    const bindings = bindingsFor(command.id, overrides);
    return { command, bindings, clash: bindings.map(binding => conflicts(command.id, binding, overrides, extras)) };
  }), [overrides, extras]);
  const shown = rows.filter(({ command, bindings, clash }) => {
    if (filter === 'changed' && !isChanged(command.id, overrides)) return false;
    if (filter === 'unassigned' && bindings.length) return false;
    if (filter === 'conflicts' && !clash.some(list => list.length)) return false;
    if (recorded) return bindings.some(binding => binding.key === recorded);
    const text = `${command.title} ${command.group} ${command.keywords ?? ''} ${bindings.map(binding => `${binding.key} ${shortcutLabel(binding.key)}`).join(' ')}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  const problems = rows.filter(row => row.clash.some(list => list.length)).length;
  const changed = Object.keys(overrides).length;

  return <SettingsPage title="Keybindings" description="Click a shortcut to change it. Changes work at once, in every window."
    actions={<button type="button" className="secondary" onClick={() => setAsText(true)}>Edit as text</button>}>
    <div className="kb-tools">
      <div className="kb-search" data-recording-shortcut={listening || undefined}>
        <Search size={14} aria-hidden="true" />
        <input type="text" role="searchbox" aria-label="Search shortcuts" placeholder={listening ? 'Press the keys to look for' : 'Search by name or keys'}
          value={recorded ? shortcutLabel(recorded) : query} readOnly={listening || Boolean(recorded)}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (listening) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') { setListening(false); return; }
              const found = recordShortcut(event.nativeEvent);
              if (found) { setRecorded(found); setListening(false); }
            } else if (event.key === 'Escape' && (query || recorded)) {
              event.preventDefault();
              event.stopPropagation();
              setQuery('');
              setRecorded('');
            }
          }} />
        {(query || recorded) && <button type="button" className="icon-button" aria-label="Clear search" onClick={() => { setQuery(''); setRecorded(''); }}><X size={13} /></button>}
        <button type="button" className="icon-button" aria-label="Search by pressing keys" title="Search by pressing keys" aria-pressed={listening}
          onClick={event => { setQuery(''); setRecorded(''); setListening(!listening); event.currentTarget.parentElement?.querySelector('input')?.focus(); }}><Keyboard size={14} /></button>
      </div>
      <Select label="Show" value={filter} options={FILTERS} onChange={setFilter} />
    </div>
    {problems > 0 && filter !== 'conflicts' && <p className="kb-warning" role="status"><TriangleAlert size={14} aria-hidden="true" />
      {problems === 1 ? 'One command shares' : `${problems} commands share`} a shortcut with another one. The one you changed wins.
      <button type="button" onClick={() => setFilter('conflicts')}>Show</button></p>}

    {GROUPS.map(group => {
      const items = shown.filter(row => row.command.group === group);
      return items.length > 0 && <SettingsSection key={group} title={group}>
        {items.map(row => <CommandRow key={row.command.id} {...row} changed={isChanged(row.command.id, overrides)} extras={extras} />)}
      </SettingsSection>;
    })}
    {(filter === 'all' && !recorded) && <Fixed words={words} onNavigate={onNavigate} />}
    {filter === 'all' && extras.length > 0 && !words.length && <SettingsSection title="This project" description="Set on the project's page, next to each action.">
      {extras.map(extra => <div className="preference-row kb-row" key={extra.id}><span className="preference-title">{extra.title}</span><span className="kb-keys"><Keys shortcut={extra.key} /></span></div>)}
    </SettingsSection>}
    {!shown.length && (words.length > 0 || recorded || filter !== 'all') && <SettingsEmpty icon={<Keyboard size={20} />} title={filter === 'all' ? 'No command matches' : filter === 'changed' ? 'You have not changed any shortcut' : 'Nothing to show here'}
      action={<button type="button" className="secondary" onClick={() => { setQuery(''); setRecorded(''); setFilter('all'); }}>Show all commands</button>} />}
    {changed > 0 && filter === 'all' && !words.length && <div className="kb-foot">
      <span>{changed === 1 ? 'One command is' : `${changed} commands are`} different from the defaults.</span>
      <ConfirmButton label="Reset all" confirm="Reset all to default" onConfirm={() => saveOverrides({})} />
    </div>}
    {asText && <TextEditor onClose={() => setAsText(false)} />}
  </SettingsPage>;
}

function CommandRow({ command, bindings, clash, changed, extras }: { command: Command; bindings: Binding[]; clash: string[][]; changed: boolean; extras: readonly Extra[] }) {
  // The place in the list that is being edited. The one after the last adds a shortcut.
  const [editing, setEditing] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const keys = useRef<HTMLSpanElement>(null);
  const save = (next: Binding[]) => { setBindings(command.id, next); setEditing(null); };
  const rest = (skip: number) => bindings.filter((_, index) => index !== skip);
  return <div className="preference-row kb-row" data-changed={changed || undefined}>
    <div className="preference-copy">
      <span className="preference-title-line"><span className="preference-title">{command.title}</span>{changed && <span className="preference-note">Changed</span>}</span>
      {clash.some(list => list.length) && <span className="kb-clash"><TriangleAlert size={12} aria-hidden="true" />Also: {[...new Set(clash.flat())].join(', ')}</span>}
    </div>
    <span className="kb-keys" ref={keys}>
      {bindings.map((binding, index) => <button key={`${binding.key}-${index}`} type="button" className="kb-key" data-clash={clash[index].length > 0 || undefined}
        aria-label={`Change ${shortcutLabel(binding.key)} for ${command.title}`} title={binding.when ? `Works when: ${describeWhen(binding.when)}` : 'Works everywhere'}
        onClick={() => setEditing(index)}><Keys shortcut={binding.key} /></button>)}
      {!bindings.length && <button type="button" className="kb-key kb-none" aria-label={`Add a shortcut for ${command.title}`} onClick={() => setEditing(0)}>Add shortcut</button>}
    </span>
    <button ref={more} type="button" className="icon-button" aria-label={`Options for ${command.title}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ellipsis size={15} /></button>
    <Popover open={menu} onClose={() => setMenu(false)} anchor={more} align="end" role="menu" label={`Options for ${command.title}`} className="ui-menu" onKeyDown={menuKeys}>
      <MenuItem disabled={bindings.length >= 6} onClick={() => { setMenu(false); setEditing(bindings.length); }}>Add another shortcut</MenuItem>
      <MenuItem disabled={!bindings.length} onClick={() => { setMenu(false); save([]); }}>Remove shortcuts</MenuItem>
      <MenuItem disabled={!changed} onClick={() => { setMenu(false); setBindings(command.id, null); }}>Reset to default</MenuItem>
      <MenuItem onClick={() => { setMenu(false); void navigator.clipboard?.writeText(command.id).catch(NOOP); }}>Copy command name</MenuItem>
    </Popover>
    <Popover open={editing !== null} onClose={() => setEditing(null)} anchor={keys} align="end" role="dialog" label={`Shortcut for ${command.title}`} className="kb-editor">
      {editing !== null && <Recorder command={command} binding={bindings[editing]} others={rest(editing)} extras={extras}
        onSave={binding => { const next = [...bindings]; next[editing] = binding; save(next); }}
        onRemove={bindings[editing] && (() => save(rest(editing)))} onCancel={() => setEditing(null)} />}
    </Popover>
  </div>;
}

function MenuItem({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>{children}</button>;
}

function describeWhen(when: string) {
  return when.split('&&').map(part => part.trim()).map(part => {
    const name = part.replace(/^!/, '');
    const text = CONDITIONS.find(([id]) => id === name)?.[1];
    return text ? (part.startsWith('!') ? `not (${text.toLowerCase()})` : text.toLowerCase()) : part;
  }).join(', ');
}

function Recorder({ command, binding, others, extras, onSave, onRemove, onCancel }: {
  command: Command; binding?: Binding; others: Binding[]; extras: readonly Extra[];
  onSave: (binding: Binding) => void; onRemove?: () => void; onCancel: () => void;
}) {
  const [key, setKey] = useState(binding?.key ?? '');
  const [when, setWhen] = useState(binding?.when ?? command.keys[0]?.when ?? '');
  const [advanced, setAdvanced] = useState(false);
  const [touched, setTouched] = useState(false);
  const overrides = useOverrides();
  const next: Binding = { key, ...(when.trim() && { when: when.trim() }) };
  const parsed = when.trim() ? parseWhen(when) : undefined;
  const condition = parsed && 'error' in parsed ? parsed.error : '';
  const problem = key ? shortcutProblem(key, isMac, command.yields) : '';
  const repeated = others.some(other => other.key === key && (other.when ?? '') === (next.when ?? ''));
  const shared = key && !condition ? conflicts(command.id, next, overrides, extras) : [];
  const ready = Boolean(key) && !problem && !condition && !repeated;
  return <>
    <strong className="kb-editor-title">{command.title}</strong>
    <ShortcutField autoFocus value={key} onChange={pressed => { setKey(pressed); setTouched(true); }} onEnter={touched && ready ? () => onSave(next) : undefined} />
    <p className="kb-editor-note" role="status" data-tone={problem || repeated ? 'error' : shared.length ? 'warn' : undefined}>
      {problem || (repeated ? 'This command already has this shortcut.' : shared.length ? `Also used by: ${shared.join(', ')}. Yours will win.` : touched ? 'Free to use. Press Enter to save.' : 'Press the new keys, then save.')}
    </p>
    {advanced ? <label className="kb-when">Only when
      <input type="text" value={when} spellCheck={false} placeholder="Always" onChange={event => { setWhen(event.target.value); setTouched(true); }} aria-invalid={Boolean(condition)} />
      <small>{condition || 'Combine with && || and !'}</small>
      <span className="kb-conditions">{CONDITIONS.map(([name, text]) => <button key={name} type="button" title={text}
        onClick={() => { setWhen(current => current.trim() ? `${current.trim()} && ${name}` : name); setTouched(true); }}>{name}</button>)}</span>
    </label> : <button type="button" className="kb-link" onClick={() => setAdvanced(true)}>{when ? `When: ${describeWhen(when)}` : 'Works everywhere'} · Change</button>}
    <div className="kb-editor-actions">
      {onRemove && <button type="button" className="secondary" onClick={onRemove}>Remove</button>}
      <span />
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      <button type="button" className="primary" disabled={!ready || !touched} onClick={() => onSave(next)}>Save</button>
    </div>
  </>;
}

/** Keys that follow another setting, or that every text field has. */
function Fixed({ words, onNavigate }: { words: string[]; onNavigate?: (page: Page) => void }) {
  const { sendShortcut, followUpBehavior } = useChatSettings();
  const [plain, modified] = followUpBehavior === 'steer' ? ['steer a running response', 'queue a follow-up'] : ['queue a follow-up', 'steer a running response'];
  const rows: [string, string][] = [
    [sendShortcut === 'enter' ? `Send, or ${plain}` : `New line, or ${plain}`, 'enter'],
    [`Send, or ${modified}`, 'mod+enter'],
    ['New line', 'shift+enter'],
    ['Stop the response, or close what is open', 'escape'],
    ['Search settings', '/'],
  ];
  const shown = rows.filter(([title, key]) => words.every(word => `${title} ${shortcutLabel(key)} fixed`.toLowerCase().includes(word)));
  if (!shown.length) return null;
  return <SettingsSection title="Always the same" description="These follow your chat settings, or work the same in every app."
    action={onNavigate && <button type="button" className="kb-link" onClick={() => onNavigate('inference')}>Chat settings</button>}>
    {shown.map(([title, key]) => <div className="preference-row kb-row" key={key}><span className="preference-title">{title}</span><span className="kb-keys"><Keys shortcut={key} /></span></div>)}
  </SettingsSection>;
}

/** The changed shortcuts as a list to copy, edit or bring from another computer. */
function TextEditor({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState(exportOverrides);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) { if (typeof element.showModal === 'function') element.showModal(); else element.setAttribute('open', ''); }
  }, []);
  return <dialog ref={dialog} className="kb-text" aria-label="Edit shortcuts as text" onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
    <h2>Your shortcuts as text</h2>
    <p>Only what differs from the defaults. A key of <code>null</code> removes the shortcut. Copy this to another computer to bring your shortcuts along.</p>
    <textarea aria-label="Shortcuts" value={text} spellCheck={false} onChange={event => { setText(event.target.value); setError(''); }}
      placeholder={'[\n  { "command": "panel.terminal", "key": "mod+j" }\n]'} />
    {error && <p className="kb-text-error" role="alert"><TriangleAlert size={13} aria-hidden="true" />{error}</p>}
    <div className="kb-editor-actions">
      <button type="button" className="secondary" onClick={() => void navigator.clipboard?.writeText(text).catch(() => setError('Could not copy. Select the text and copy it yourself.'))}>Copy</button>
      <span />
      <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="primary" onClick={() => {
        try { saveOverrides(importOverrides(text.trim() || '[]')); onClose(); }
        catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
      }}>Save</button>
    </div>
  </dialog>;
}
