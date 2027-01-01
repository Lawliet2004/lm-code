import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { CodeBlock } from './CodeBlock';
import { DiffLines } from './DiffView';
import { errorMessage } from '../lib/api';
import type { ToolApproval } from '../lib/types';
import { MarkdownView } from './MarkdownView';
import { Parameters } from './Parameters';
import { suggestRule, type RuleSuggestion } from '../lib/ruleSuggestion';
import { approvalPreview, type ProposedChange } from '../lib/approvalPreview';
import { changeWords } from '../lib/fileChange';
import { languageFromPath } from '../lib/highlight';
import { OptionSelect } from './ui/OptionSelect';

export { PermissionSelector } from './PermissionSelector';

type McpFieldValue = string | boolean | string[] | undefined;

/// Native structured form for one MCP input request (form elicitation or an
/// `inputRequired` continuation). Server labels/descriptions render as plain
/// text; nothing here navigates, executes, or pre-submits a default — Send,
/// Decline and Cancel are explicit user actions. Invalid answers surface the
/// backend's rejection while the request stays pending.
function McpInputDialog({ request, sessionLabel, onResolve }: { request: ToolApproval; sessionLabel?: string; onResolve: (action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = request.form;
  const fields = form?.fields ?? [];
  const [values, setValues] = useState<Record<string, McpFieldValue>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
    }
  }, []);
  const label = (field: import('../lib/types').McpInputField) => field.title || field.name;
  const set = (name: string, value: McpFieldValue) => setValues(current => ({ ...current, [name]: value }));
  async function decide(action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) {
    setBusy(true); setError('');
    try { await onResolve(action, content); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  function accept() {
    const content: Record<string, unknown> = {};
    for (const field of fields) {
      const raw = values[field.name];
      const empty = raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0);
      if (empty) {
        if (field.required) { setError(`${label(field)} is required.`); return; }
        continue;
      }
      switch (field.kind) {
        case 'text': {
          const text = String(raw);
          if (field.minLength !== undefined && text.length < field.minLength) { setError(`${label(field)} needs at least ${field.minLength} characters.`); return; }
          if (field.maxLength !== undefined && text.length > field.maxLength) { setError(`${label(field)} allows at most ${field.maxLength} characters.`); return; }
          content[field.name] = text;
          break;
        }
        case 'number':
        case 'integer': {
          const parsed = field.kind === 'integer' ? Number(raw) : Number.parseFloat(String(raw));
          if (!Number.isFinite(parsed) || (field.kind === 'integer' && !Number.isInteger(parsed))) { setError(`${label(field)} must be a ${field.kind === 'integer' ? 'whole number' : 'number'}.`); return; }
          if (field.minimum !== undefined && parsed < field.minimum) { setError(`${label(field)} must be at least ${field.minimum}.`); return; }
          if (field.maximum !== undefined && parsed > field.maximum) { setError(`${label(field)} must be at most ${field.maximum}.`); return; }
          content[field.name] = parsed;
          break;
        }
        case 'boolean': {
          if (typeof raw !== 'boolean') { setError(`${label(field)} needs a yes or no answer.`); return; }
          content[field.name] = raw;
          break;
        }
        case 'select': {
          if (!field.options?.some(option => option.value === raw)) { setError(`Choose an option for ${label(field)}.`); return; }
          content[field.name] = raw;
          break;
        }
        case 'multi': {
          const picked = Array.isArray(raw) ? raw : [];
          if (field.minItems !== undefined && picked.length < field.minItems) { setError(`Choose at least ${field.minItems} for ${label(field)}.`); return; }
          if (field.maxItems !== undefined && picked.length > field.maxItems) { setError(`Choose at most ${field.maxItems} for ${label(field)}.`); return; }
          if (picked.some(value => !field.options?.some(option => option.value === value))) { setError(`Invalid choice in ${label(field)}.`); return; }
          content[field.name] = picked;
          break;
        }
      }
    }
    void decide('accept', content);
  }
  const inputType = (format?: string) => format === 'email' ? 'email' : format === 'uri' ? 'url' : format === 'date' ? 'date' : format === 'date-time' ? 'datetime-local' : 'text';
  const source = request.localServerName || request.connector;
  return <dialog ref={dialog} className="tool-approval" aria-labelledby="approval-title" onCancel={event => { event.preventDefault(); if (!busy) void decide('cancel'); }}>
    <h2 id="approval-title">{source} is asking for input</h2>
    {sessionLabel && <p className="approval-session">Thread: {sessionLabel}</p>}
    <p>The MCP server {request.localServerName ? <><code>{request.localServerName}</code> (id: <code>{request.connector}</code>)</> : <code>{request.connector}</code>} needs this information to continue <strong>{request.name}</strong>. Your answers are sent only to that server.</p>
    {form?.message && <p className="approval-purpose">{form.message}</p>}
    <form onSubmit={event => { event.preventDefault(); accept(); }}>
      {fields.map(field => <div key={field.name} className="mcp-form-field">
        {field.kind === 'boolean' ? (
          <label>{label(field)}{field.required ? ' *' : ''}
            <OptionSelect label={label(field)} value={values[field.name] === true ? 'yes' : values[field.name] === false ? 'no' : ''} disabled={busy}
              onChange={next => set(field.name, next === '' ? undefined : next === 'yes')}>
              <option value="">{field.required ? 'Choose…' : 'Unanswered'}{typeof field.default === 'boolean' ? ` (default: ${field.default ? 'yes' : 'no'})` : ''}</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </OptionSelect>
          </label>
        ) : field.kind === 'select' ? (
          <label>{label(field)}{field.required ? ' *' : ''}
            <OptionSelect label={label(field)} value={typeof values[field.name] === 'string' ? values[field.name] as string : ''} disabled={busy} onChange={next => set(field.name, next === '' ? undefined : next)}>
              <option value="">Choose…{typeof field.default === 'string' ? ` (default: ${field.default})` : ''}</option>
              {field.options?.map(option => <option key={option.value} value={option.value}>{option.label || option.value}</option>)}
            </OptionSelect>
          </label>
        ) : field.kind === 'multi' ? (
          <fieldset>
            <legend>{label(field)}{field.required ? ' *' : ''}</legend>
            {field.options?.map(option => {
              const picked = Array.isArray(values[field.name]) ? values[field.name] as string[] : [];
              return <label key={option.value} className="mcp-form-choice"><input type="checkbox" disabled={busy} checked={picked.includes(option.value)}
                onChange={event => set(field.name, event.target.checked ? [...picked, option.value] : picked.filter(value => value !== option.value))} />{option.label || option.value}</label>;
            })}
            {(field.minItems !== undefined || field.maxItems !== undefined) && <span className="preference-desc">{field.minItems !== undefined ? `at least ${field.minItems}` : ''}{field.minItems !== undefined && field.maxItems !== undefined ? ' · ' : ''}{field.maxItems !== undefined ? `at most ${field.maxItems}` : ''}</span>}
          </fieldset>
        ) : (
          <label>{label(field)}{field.required ? ' *' : ''}
            <input aria-label={label(field)} type={field.kind === 'text' ? inputType(field.format) : 'number'} step={field.kind === 'integer' ? 1 : field.kind === 'number' ? 'any' : undefined} disabled={busy}
              placeholder={field.default !== undefined ? `default: ${String(field.default)}` : undefined}
              value={typeof values[field.name] === 'string' ? values[field.name] as string : ''}
              onChange={event => set(field.name, event.target.value)} />
          </label>
        )}
        {field.description && <p className="preference-desc">{field.description}</p>}
      </div>)}
      <div className="connector-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void decide('cancel')}>Cancel</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void decide('decline')}>Decline</button>
        <button type="submit" className="primary" disabled={busy}>Send</button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
  </dialog>;
}

/** One file of a request, as the change it would make. */
function ChangePreview({ change, named }: { change: ProposedChange; named: boolean }) {
  const path = change.destination ?? change.path;
  if (!named && !change.diffs.length && change.content === undefined && !change.place) return null;
  return <section className="approval-patch" data-unplaced={!change.placed || undefined} aria-label={named ? `Proposed change to ${path}` : 'Proposed change'}>
    {named && <p className="approval-file">{changeWords(change.kind).ask} <code>{change.destination ? `${change.path} → ${path}` : path}</code></p>}
    {change.place && <p className="approval-file">{change.place}</p>}
    {change.diffs.map((diff, index) => <DiffLines key={index} compact diff={diff} path={path} />)}
    {change.content !== undefined && <CodeBlock title={named ? undefined : path} code={change.content} language={languageFromPath(path)} ariaLabel="Proposed file" />}
  </section>;
}

export function ApprovalDialog({ root, fromAgent, request, sessionLabel, onMakeRule, onResolve, onResolveAskUser, onResolveMcpInput }: { root?: string; fromAgent?: boolean; request: ToolApproval; sessionLabel?: string; /** Opens the rules page with a rule for this. Nothing is saved here. */ onMakeRule?: (suggestion: RuleSuggestion) => void; onResolve: (allow: boolean) => Promise<void>; onResolveAskUser?: (choice: string | null) => Promise<void>; onResolveMcpInput?: (action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [freeform, setFreeform] = useState('');
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
      // It can open while someone is typing a follow-up. A key meant for the
      // composer must not press a button, so the dialog itself takes the focus.
      if (request.kind === undefined || request.kind === 'tool') element.focus({ preventScroll: true });
    }
    // Only on opening: the request of an open dialog never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function resolve(allow: boolean) {
    setBusy(true); setError('');
    try { await onResolve(allow); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  async function resolveChoice(choice: string | null) {
    if (!onResolveAskUser) { await resolve(choice !== null); return; }
    setBusy(true); setError('');
    try { await onResolveAskUser(choice); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  if (request.kind === 'mcp_input' && request.form && onResolveMcpInput) {
    return <McpInputDialog request={request} sessionLabel={sessionLabel} onResolve={onResolveMcpInput} />;
  }
  const isAskUser = request.kind === 'ask_user';
  const isPlanApproval = request.kind === 'plan_approval';
  const question = typeof request.arguments.question === 'string' ? request.arguments.question : '';
  const options = Array.isArray(request.arguments.options) ? (request.arguments.options as unknown[]).filter((o): o is string => typeof o === 'string') : [];
  if (request.connector === 'Local execution' && request.name === 'install_package' && request.installCommand) {
    return <dialog ref={dialog} className="tool-approval" aria-labelledby="approval-title" onCancel={event => { event.preventDefault(); if (!busy) void resolve(false); }}>
      <h2 id="approval-title">Install <code>{String(request.arguments.package)}</code> as administrator?</h2>
      {sessionLabel && <p className="approval-session">Thread: {sessionLabel}</p>}
      <p>APT will use your system’s configured repositories. It may install dependencies, update software and run package scripts as root.</p>
      <pre className="approval-arguments">{request.installCommand}</pre>
      <p>Enter your password only in the Linux authentication dialog from Polkit. LM Code never needs your password.</p>
      {error && <p role="alert">{error}</p>}
      <div className="connector-actions">
        <button type="button" autoFocus className="secondary" disabled={busy} onClick={() => void resolve(false)}>Cancel</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void resolve(true)}>Allow once</button>
      </div>
    </dialog>;
  }
  if (isPlanApproval) {
    const plan = typeof request.arguments.plan === 'string' ? request.arguments.plan : '';
    const summary = typeof request.arguments.summary === 'string' ? request.arguments.summary : '';
    return <dialog ref={dialog} className="tool-approval" aria-labelledby="approval-title" onCancel={event => { event.preventDefault(); if (!busy) void resolveChoice(null); }}>
      <h2 id="approval-title">Review the proposed plan</h2>
      {sessionLabel && <p className="approval-session">Thread: {sessionLabel}</p>}
      {summary && <p className="approval-purpose">{summary}</p>}
      <div className="approval-plan"><MarkdownView content={plan} /></div>
      <form onSubmit={event => { event.preventDefault(); const feedback = freeform.trim(); if (!feedback) { setError('Describe the changes you want, or approve the plan.'); return; } void resolveChoice(feedback); }}>
        <label>Request changes<textarea aria-label="Plan feedback" maxLength={4000} value={freeform} disabled={busy} onChange={e => setFreeform(e.target.value)} placeholder="What should change?" /></label>
        <div className="connector-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => void resolveChoice(null)}>Decline</button>
          <button type="submit" className="secondary" disabled={busy}>Request changes</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void resolveChoice('approved')}>Approve</button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
    </dialog>;
  }
  if (isAskUser) {
    return <dialog ref={dialog} className="tool-approval" aria-labelledby="approval-title" onCancel={event => { event.preventDefault(); if (!busy) void resolveChoice(null); }}>
      <h2 id="approval-title">{question || 'The assistant has a question'}</h2>
      {sessionLabel && <p className="approval-session">Thread: {sessionLabel}</p>}
      {options.length > 0 && <div className="connector-actions" role="group" aria-label="Answer options">
        {options.map(option => <button key={option} type="button" className="secondary" disabled={busy} onClick={() => void resolveChoice(option)}>{option}</button>)}
      </div>}
      <form onSubmit={event => { event.preventDefault(); const answer = freeform.trim(); if (!answer) { setError('Choose an option or enter an answer.'); return; } void resolveChoice(answer); }}>
        <label>Or type your own answer<input aria-label="Your answer" maxLength={4000} value={freeform} disabled={busy} onChange={e => setFreeform(e.target.value)} placeholder="Type an answer…" /></label>
        <div className="connector-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => void resolveChoice(null)}>Decline</button>
          <button type="submit" className="primary" disabled={busy}>Answer</button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
    </dialog>;
  }
  const preview = approvalPreview(request, { root, fromAgent });
  const suggestion = onMakeRule ? suggestRule(request, { root, fromAgent }) : null;
  return <dialog ref={dialog} tabIndex={-1} className="tool-approval" aria-labelledby="approval-title" onCancel={event => { event.preventDefault(); if (!busy) void resolve(false); }}>
    <h2 id="approval-title">{preview.title}</h2>
    {sessionLabel && <p className="approval-session">Thread: {sessionLabel}{request.subagentLabel && ` · Subagent: ${request.subagentLabel}`}</p>}
    {request.localServerName && <p>This local server runs with your account’s file and network permissions. Review the arguments before allowing this action. Server ID: <code>{request.connector}</code></p>}
    {request.purpose && <p className="approval-purpose">{fromAgent ? '' : 'Current task: '}{request.purpose}</p>}
    {preview.tool && <p><strong>{preview.tool}</strong></p>}
    <p className="approval-notes">{preview.note}</p>
    {preview.cwd && <p>Working directory <code>{preview.cwd}</code></p>}
    {preview.plan && <div className="approval-plan"><MarkdownView content={preview.plan} /></div>}
    {preview.changes.map((change, index) => <ChangePreview key={index} change={change} named={preview.changes.length > 1} />)}
    {preview.command !== undefined && <CodeBlock code={preview.command} language="bash" defaultWrap ariaLabel="Requested command" />}
    {preview.description && <p className="approval-purpose">{preview.description}</p>}
    {preview.source && <>
      <p>Language: {preview.source.language} · Timeout: {preview.source.timeout === undefined ? 'Configured limit' : `${preview.source.timeout} seconds`}</p>
      {preview.source.file && <p>Script: {preview.source.file}. The file must still match this source when execution begins.</p>}
      <CodeBlock code={preview.source.code} language={preview.source.language} defaultWrap ariaLabel="Requested script" />
    </>}
    {Object.keys(preview.rest).length > 0 && <Parameters args={preview.rest} />}
    <details className="approval-request">
      <summary><ChevronRight size={14} aria-hidden="true" />Full request</summary>
      <pre className="approval-arguments">{JSON.stringify(request.arguments, null, 2)}</pre>
    </details>
    {error && <p role="alert">{error}</p>}
    <div className="connector-actions">{suggestion && <button type="button" className="approval-rule" disabled={busy} title="Opens Settings, where you decide what this rule covers" onClick={() => onMakeRule!(suggestion)}>Make a rule…</button>}<button type="button" className="secondary" disabled={busy} onClick={() => void resolve(false)}>Deny</button><button type="button" className="primary" disabled={busy} onClick={() => void resolve(true)}>Allow once</button></div>
  </dialog>;
}
