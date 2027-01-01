import { ArrowDown, ArrowUp, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { setRuleSuggestion, useRuleSuggestion } from '../lib/ruleSuggestion';
import type { AccessMode, PermissionRuleView } from '../lib/types';
import { SettingsLoadError } from '../settings/SettingsLayout';
import { SettingsEmpty, SettingsPage, SettingsSection } from '../settings/ui';
import { Choice, TextField } from './ui/Fields';
import { Select } from './ui/Select';
import './PermissionRulesSettings.css';

type Action = PermissionRuleView['action'];
type Effect = PermissionRuleView['effect'];
interface Row extends PermissionRuleView { key: number }

const EFFECTS = [
  { value: 'allow', label: 'Always allow' }, { value: 'ask', label: 'Always ask' }, { value: 'deny', label: 'Never allow' },
] as const satisfies readonly { value: Effect; label: string }[];
const ACTIONS = [
  { value: 'command', label: 'the command', hint: 'cargo test* covers its arguments, not a second command after it' },
  { value: 'path', label: 'the file', hint: '** goes into folders, * stays in one' },
  { value: 'host', label: 'the site', hint: '*.example.com covers its subdomains' },
  { value: 'tool', label: 'the tool', hint: 'workspace_* covers a family of tools' },
] as const satisfies readonly { value: Action; label: string; hint: string }[];
const EXAMPLES: Record<Action, string> = { command: 'npm test*', path: 'src/**', host: '*.example.com', tool: 'workspace_*' };
const TRY: Record<Action, string> = { command: 'npm test -- cart', path: 'src/cart.ts', host: 'api.example.com', tool: 'shell_run' };
const STARTERS: { text: string; rule: PermissionRuleView }[] = [
  { text: 'Run tests without asking', rule: { action: 'command', resource: 'npm test*', effect: 'allow' } },
  { text: 'Keep out of .env files', rule: { action: 'path', resource: '**/.env*', effect: 'deny' } },
  { text: 'Ask before every push', rule: { action: 'command', resource: 'git push*', effect: 'ask' } },
];
const MODES = [{ value: 'ask', label: 'Ask' }, { value: 'autoApprove', label: 'Auto-approve' }, { value: 'fullAccess', label: 'Full access' }] as const;
const ANSWERS = { allow: 'runs without asking', ask: 'asks you first', deny: 'is refused' } as const;
let keys = 0;
const row = (rule: PermissionRuleView): Row => ({ ...rule, key: ++keys });

/** The person's own decisions, which come before the permission mode. A model can never write one. */
export function PermissionRulesSettings({ accessMode = 'ask' }: { accessMode?: AccessMode }) {
  // Unknown until they are read. Saving replaces all of them, so a list that could not be read must not look empty.
  const [rules, setRules] = useState<Row[] | null>(nativeAvailable ? null : []);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    setLoadError('');
    try { const found = await api.listPermissionRules(); if (id === request.current) setRules(found.map(row)); }
    catch (e) { if (id === request.current) setLoadError(errorMessage(e)); }
  }, []);
  useEffect(() => { if (nativeAvailable) void load(); return () => { request.current++; }; }, [load]);

  /** A rule without a pattern is still being written, so it is not saved yet. */
  async function change(next: Row[]) {
    const before = rules;
    setRules(next); setError(''); setSaved(false);
    const ready = next.filter(rule => rule.resource.trim());
    try { await api.savePermissionRules(ready.map(({ action, resource, effect }) => ({ action, resource: resource.trim(), effect }))); setSaved(true); }
    catch (e) { setRules(before); setError(errorMessage(e)); throw e; }
  }
  const suggestion = useRuleSuggestion();
  const [offer, setOffer] = useState<PermissionRuleView | null>(null);
  useEffect(() => { setOffer(suggestion?.rule ?? null); }, [suggestion]);
  const quietly = (next: Row[]) => void change(next).catch(() => {});
  const move = (index: number, step: number) => { const next = [...rules!]; [next[index], next[index + step]] = [next[index + step], next[index]]; quietly(next); };
  const add = (rule: PermissionRuleView) => (rule.resource ? quietly([...(rules ?? []), row(rule)]) : setRules([...(rules ?? []), row(rule)]));

  return <SettingsPage title="Permission rules" description="Your own decisions about single commands, files, sites and tools. They come before the permission mode, also in full access, and answer connected agents whenever those ask.">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {!nativeAvailable ? <SettingsEmpty icon={<ShieldCheck size={20} />} title="Permission rules need the desktop app" /> : <>
      {offer && suggestion && <section className="rule-offer" aria-label="New rule from a request">
        <p><strong>New rule</strong> <span>From “{suggestion.from}”. Check what it covers. It counts once you save it.</span></p>
        <div><Select label="Decision of the new rule" value={offer.effect} options={EFFECTS} align="start" onChange={effect => setOffer({ ...offer, effect })} />
          <Select label="The new rule is about" value={offer.action} options={ACTIONS} align="start" onChange={action => setOffer({ ...offer, action })} />
          <input type="text" className="rule-offer-pattern" aria-label="Pattern of the new rule" value={offer.resource} maxLength={1024} spellCheck={false} autoComplete="off" onChange={event => setOffer({ ...offer, resource: event.target.value })} /></div>
        <footer><button type="button" className="secondary" onClick={() => setRuleSuggestion(null)}>Discard</button>
          <button type="button" className="primary" disabled={!rules || !offer.resource.trim()} onClick={() => void change([...(rules ?? []), row({ ...offer, resource: offer.resource.trim() })]).then(() => setRuleSuggestion(null), () => {})}>Save rule</button></footer>
      </section>}
      <SettingsSection title="Rules" description="When several match, the lowest one decides." action={<>{saved && <span className="preference-note" role="status">Saved</span>}
        <button type="button" className="secondary" disabled={!rules} onClick={() => add({ action: 'command', resource: '', effect: 'allow' })}><Plus size={14} aria-hidden="true" /> Add rule</button></>}>
        {loadError ? <SettingsLoadError what="permission rules" error={loadError} onRetry={() => void load()}>
          <button type="button" className="secondary" onClick={() => { setLoadError(''); setRules([]); }}>Start a new list</button></SettingsLoadError>
        : rules === null ? <p className="settings-foot" role="status">Reading…</p>
        : !rules.length ? <SettingsEmpty icon={<ShieldCheck size={20} />} title="No rules yet" action={<span className="rule-starters">{STARTERS.map(item => <button key={item.text} type="button" className="secondary" onClick={() => add(item.rule)}>{item.text}</button>)}</span>}>
            Every call follows the permission mode. Start with one of these, or add your own.</SettingsEmpty>
        : <ol className="rule-list">{rules.map((rule, index) => <li key={rule.key} data-effect={rule.effect}>
          <Select label={`Rule ${index + 1} decision`} value={rule.effect} options={EFFECTS} align="start" onChange={effect => quietly(rules.map(item => (item.key === rule.key ? { ...item, effect } : item)))} />
          <Select label={`Rule ${index + 1} is about`} value={rule.action} options={ACTIONS} align="start" onChange={action => quietly(rules.map(item => (item.key === rule.key ? { ...item, action } : item)))} />
          <TextField label={`Rule ${index + 1} pattern`} mono wide value={rule.resource} placeholder={EXAMPLES[rule.action]} maxLength={1024}
            onCommit={resource => { if (!resource) throw new Error('Write what it is about, or remove the rule.'); return change(rules.map(item => (item.key === rule.key ? { ...item, resource } : item))); }} />
          <span className="rule-tools">
            <button type="button" className="icon-button" aria-label={`Move rule ${index + 1} up`} title="Up" disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
            <button type="button" className="icon-button" aria-label={`Move rule ${index + 1} down`} title="Down" disabled={index === rules.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
            <button type="button" className="icon-button" aria-label={`Remove rule ${index + 1}`} title="Remove" onClick={() => quietly(rules.filter(item => item.key !== rule.key))}><Trash2 size={14} /></button>
          </span></li>)}</ol>}
      </SettingsSection>
      {rules && <Trial rules={rules} usual={accessMode} />}
    </>}
  </SettingsPage>;
}

/** Shows what would happen, so nobody has to find out with a real command. */
function Trial({ rules, usual }: { rules: Row[]; usual: AccessMode }) {
  const [action, setAction] = useState<Action>('command');
  const [text, setText] = useState('');
  const [mode, setMode] = useState<AccessMode>(usual);
  const [answer, setAnswer] = useState<{ effect: Effect; rule?: number | null; reason?: string | null }>();
  const [error, setError] = useState('');
  const complete = rules.filter(rule => rule.resource.trim());
  const probe = JSON.stringify([action, text.trim(), mode, complete.map(({ action, resource, effect }) => [action, resource, effect])]);
  useEffect(() => {
    if (!text.trim()) { setAnswer(undefined); setError(''); return; }
    let current = true;
    // Typing asks once it pauses.
    const timer = setTimeout(() => {
      void api.tryPermissionRules(action, text.trim(), mode).then(value => { if (current) { setAnswer(value); setError(''); } }, e => { if (current) { setAnswer(undefined); setError(errorMessage(e)); } });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  // The rules are part of the question.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probe]);
  const position = answer?.rule == null ? undefined : rules.indexOf(complete[answer.rule]) + 1;
  return <SettingsSection title="Try it" description="Nothing runs. This only shows what your rules decide.">
    <div className="rule-trial">
      <Select label="Kind" value={action} options={ACTIONS.map(({ value, label }) => ({ value, label: label.replace('the ', '').replace(/^./, letter => letter.toUpperCase()) }))} align="start" onChange={setAction} />
      <input type="text" aria-label="What to try" value={text} placeholder={TRY[action]} autoComplete="off" spellCheck={false} maxLength={1024} onChange={event => setText(event.target.value)} />
      <Choice label="Permission mode" value={mode} options={MODES} onChange={setMode} />
    </div>
    <p className="rule-answer" role="status" data-effect={answer?.effect}>{error || (!answer ? 'Write a command, file, site or tool.' : <><strong>It {ANSWERS[answer.effect]}</strong> {answer.reason ? answer.reason : position ? `because of rule ${position}.` : 'because no rule matches and the permission mode decides.'}</>)}</p>
  </SettingsSection>;
}
