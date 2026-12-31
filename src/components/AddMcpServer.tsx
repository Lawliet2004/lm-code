import { useEffect, useMemo, useState } from 'react';
import { Check, Globe, Loader, SquareTerminal, TriangleAlert, X } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { isPlaceholder, parseMcp, shownCommand, type McpDraft } from '../lib/mcpImport';
import type { ConnectorView } from '../lib/types';

/** Arguments a server cannot start without, such as a folder or a key. */
const unfilled = (arg: string) => isPlaceholder(arg.replace(/^[\w-]+=/, '')) || /^(?:\/|[A-Z]:\\)?(?:path|absolute)[\\/]to\b/i.test(arg);
const missingArgs = (args: string[]) => args.map((arg, index) => unfilled(arg) ? index : -1).filter(index => index >= 0);

export function draftReady(draft: McpDraft): boolean {
  if (!draft.name.trim()) return false;
  if (draft.kind === 'remote') return /^https?:\/\/\S+$/i.test(draft.url.trim()) && (draft.auth.type !== 'header' || !!draft.token.trim());
  return !!draft.command.trim() && missingArgs(draft.args).length === 0 && Object.values(draft.env).every(value => !isPlaceholder(value));
}

function Field({ label, value, onChange, secret, hint, mono, example }: { label: string; value: string; onChange: (value: string) => void; secret?: boolean; hint?: string; mono?: boolean; example?: string }) {
  return <label className="mcp-field"><span>{label}{hint && <small>{hint}</small>}</span>
    <input type={secret ? 'password' : 'text'} className={mono ? 'mono' : undefined} autoComplete="off" spellCheck={false} placeholder={example} value={value} onChange={event => onChange(event.target.value)} /></label>;
}

function DraftForm({ draft, onChange }: { draft: McpDraft; onChange: (draft: McpDraft) => void }) {
  // The gaps found in the pasted text keep their fields while they are filled.
  const [asked] = useState(() => draft.kind === 'local' ? missingArgs(draft.args).map(index => ({ index, example: draft.args[index] })) : []);
  if (draft.kind === 'remote') return <>
    <Field label="Name" value={draft.name} onChange={name => onChange({ ...draft, name })} />
    <Field label="Address" value={draft.url} mono onChange={url => onChange({ ...draft, url })} />
    <div className="mcp-field"><span>Sign-in</span>
      <div className="mcp-choice" role="group" aria-label="Sign-in">
        <button type="button" aria-pressed={draft.auth.type !== 'header'} onClick={() => onChange({ ...draft, auth: { type: 'oauth' }, token: '' })}>Browser, if needed</button>
        <button type="button" aria-pressed={draft.auth.type === 'header'} onClick={() => onChange({ ...draft, auth: { type: 'header', name: null } })}>API key</button>
      </div></div>
    {draft.auth.type === 'header' && <>
      <Field label="API key" value={draft.token} secret onChange={token => onChange({ ...draft, token })} />
      <Field label="Header" hint="Empty for Authorization: Bearer" mono value={draft.auth.name ?? ''} onChange={name => onChange({ ...draft, auth: { type: 'header', name: name.trim() || null } })} />
    </>}
  </>;
  return <>
    <Field label="Name" value={draft.name} onChange={name => onChange({ ...draft, name })} />
    {asked.map(({ index, example }) => <Field key={index} label={draft.args[index - 1]?.startsWith('--') ? draft.args[index - 1] : `Argument ${index + 1}`} example={example} mono value={draft.args[index] === example ? '' : draft.args[index]}
      onChange={value => onChange({ ...draft, args: draft.args.map((arg, position) => position === index ? value || example : arg) })} />)}
    {Object.entries(draft.env).map(([name, value]) => <Field key={name} label={name} secret={/key|token|secret|password/i.test(name)} mono={!/key|token|secret|password/i.test(name)}
      value={isPlaceholder(value) ? '' : value} onChange={next => onChange({ ...draft, env: { ...draft.env, [name]: next } })} />)}
    <p className="mcp-runs"><SquareTerminal size={14} aria-hidden="true" /><span>Starts <code>{shownCommand(draft.command, draft.args)}</code> on this computer, with your access to files and the internet.</span></p>
  </>;
}

type Progress = { state: 'working' | 'done' | 'failed'; text: string };

/** Paste once, fill in what is missing, connect. */
export function AddMcpServer({ initial, directory, onAdded, onCancel }: {
  initial?: { drafts: McpDraft[]; note?: string }; directory?: string; onAdded: (connector: ConnectorView) => void; onCancel?: () => void;
}) {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<McpDraft[]>(initial?.drafts ?? []);
  const [progress, setProgress] = useState<Record<number, Progress>>({});
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const found = useMemo(() => parseMcp(text), [text]);
  useEffect(() => { if (!initial) { setDrafts(found); setProgress({}); } }, [found, initial]);
  const waiting = drafts.map((_, index) => index).filter(index => progress[index]?.state !== 'done');

  async function addRemote(draft: Extract<McpDraft, { kind: 'remote' }>): Promise<ConnectorView> {
    const server = { id: `custom-${crypto.randomUUID()}`, name: draft.name.trim(), url: draft.url.trim() };
    const undo = () => api.removeRemoteConnector(server.id).catch(() => {});
    if (draft.auth.type === 'header') {
      await api.saveRemoteConnector({ ...server, auth: draft.auth });
      try { return await api.connectConnector(server.id, draft.token.trim()); } catch (cause) { await undo(); throw cause; }
    }
    // Many servers are open. Ask for a sign-in only when this one is not.
    await api.saveRemoteConnector({ ...server, auth: { type: 'none' } });
    try { return await api.connectConnector(server.id); } catch (open) {
      try {
        await api.saveRemoteConnector({ ...server, auth: { type: 'oauth' } });
        setSigningIn(true);
        return await api.signInConnector(server.id);
      } catch (signIn) {
        await undo();
        // Without sign-in settings, the first answer explains more.
        throw /could not be discovered/i.test(errorMessage(signIn)) ? open : signIn;
      } finally { setSigningIn(false); }
    }
  }
  async function addLocal(draft: Extract<McpDraft, { kind: 'local' }>): Promise<ConnectorView> {
    const { executable, home } = await api.resolveConnectorCommand(draft.command.trim());
    if (!executable) throw new Error(missingProgram(draft.command.trim()));
    const id = `local-${crypto.randomUUID()}`;
    await api.saveLocalConnector({ id, name: draft.name.trim(), executable, arguments: draft.args, environment: draft.env, workingDirectory: draft.directory || directory || home });
    try { return await api.connectConnector(id); } catch (cause) {
      await api.removeLocalConnector(id).catch(() => {});
      throw new Error(`${errorMessage(cause)} Run the command in a terminal to see its own message.`);
    }
  }
  async function add() {
    setBusy(true);
    for (const index of waiting) {
      const draft = drafts[index];
      const report = (state: Progress['state'], words: string) => setProgress(current => ({ ...current, [index]: { state, text: words } }));
      report('working', draft.kind === 'local' ? 'Starting. The first start may download the server.' : 'Connecting');
      try {
        const connector = await (draft.kind === 'remote' ? addRemote(draft) : addLocal(draft));
        report('done', `Connected with ${connector.tools.length} ${connector.tools.length === 1 ? 'tool' : 'tools'}`);
        onAdded(connector);
      } catch (cause) { report('failed', errorMessage(cause)); }
    }
    setBusy(false);
  }
  const done = drafts.length > 0 && waiting.length === 0;
  const close = () => { setText(''); setDrafts([]); setProgress({}); onCancel?.(); };

  return <section className="mcp-add" aria-labelledby="mcp-add-title">
    <div className="mcp-add-head"><h2 id="mcp-add-title">{initial ? `Connect ${initial.drafts.map(draft => draft.name).join(', ')}` : 'Add an MCP server'}</h2>
      {onCancel && <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={close}><X size={15} /></button>}</div>
    {initial?.note && <p>{initial.note}</p>}
    {!initial && <>
      <p>Paste what the server’s page gives you: an address, a command, or a JSON config.</p>
      <textarea aria-label="Server address, command or config" spellCheck={false} disabled={busy} rows={text.includes('\n') ? 6 : 2} value={text}
        placeholder={'https://mcp.example.com/mcp\nnpx -y @example/mcp-server'} onChange={event => setText(event.target.value)} />
      {text.trim() && !drafts.length && <p className="mcp-hint" role="status">This does not look like a server yet. Try an address that starts with https://, a command such as npx or uvx, or the JSON with “mcpServers”.</p>}
    </>}
    {drafts.map((draft, index) => {
      const state = progress[index];
      const kind = draft.kind === 'remote' ? 'Web service' : 'Program on this computer';
      return <section key={index} className="mcp-draft" aria-label={`${kind}: ${draft.name}`}>
        <div className="mcp-draft-head">{draft.kind === 'remote' ? <Globe size={14} aria-hidden="true" /> : <SquareTerminal size={14} aria-hidden="true" />}<span>{kind}</span>
          {drafts.length > 1 && !state && <button type="button" className="icon-button" aria-label={`Leave out ${draft.name}`} disabled={busy} onClick={() => setDrafts(current => current.filter((_, position) => position !== index))}><X size={14} /></button>}
        </div>
        <fieldset disabled={busy || state?.state === 'done'}>
          <DraftForm key={`${index}-${text.length}`} draft={draft} onChange={next => setDrafts(current => current.map((item, position) => position === index ? next : item))} />
        </fieldset>
        {state && <p className="mcp-state" data-state={state.state} role={state.state === 'failed' ? 'alert' : 'status'}>
          {state.state === 'working' ? <Loader size={14} aria-hidden="true" /> : state.state === 'done' ? <Check size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />}
          <span>{signingIn && state.state === 'working' ? 'Finish the sign-in in your browser.' : state.text}</span></p>}
      </section>;
    })}
    {drafts.length > 0 && <div className="mcp-add-actions">
      {done ? <button type="button" className="primary" onClick={close}>Done</button>
        : <button type="button" className="primary" disabled={!nativeAvailable || busy || !waiting.every(index => draftReady(drafts[index]))} onClick={() => void add()}>
          {busy ? 'Connecting…' : waiting.length > 1 ? `Add ${waiting.length} servers` : 'Add and connect'}</button>}
      {signingIn && <button type="button" className="secondary" onClick={() => void api.cancelConnectorSignIn().catch(() => {})}>Cancel sign-in</button>}
      <small>Keys are encrypted on this device.</small>
    </div>}
  </section>;
}

function missingProgram(command: string): string {
  const name = command.split(/[\\/]/).pop() ?? command;
  const need = /^(npx|npm|node)$/.test(name) ? 'Install Node.js' : /^(uvx|uv)$/.test(name) ? 'Install uv from astral.sh/uv'
    : /^(docker|podman)$/.test(name) ? `Install and start ${name}` : /^bunx?$/.test(name) ? 'Install Bun' : 'Check the name or give its full path';
  return `“${command}” was not found on this computer. ${need}, then try again.`;
}
