import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccumulatedAnsiParser } from '../lib/ansi';
import { proposedChange } from '../lib/approvalPreview';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';
import { Glide } from '../lib/glide';
import { highlightCode } from '../lib/highlight';
import { canAnimate } from '../lib/motion';
import { processOfStep, useOwnedProcess } from '../lib/ownedProcess';
import { toolRecord } from '../lib/toolActivity';
import { useToolOutput } from '../lib/toolOutput';
import type { Step, Thought } from '../lib/activityFeed';
import { useFlow } from '../hooks/useFlow';

/** Most steps are over sooner than this, and would only flicker. */
const PATIENCE = { thought: 260, step: 650 };
/** Long enough to fold. The last text stays until then. */
const FOLDING = 260;
const LINES = 40;

/** The end of a text, cut at a line. */
function tail(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n');
  return lines.slice(-LINES).join('\n');
}

/** Reasoning as plain sentences. Its titles are on the row above. */
function plainThought(text: string): string {
  return text.replace(/(^|\n)\*\*[^*\n]+\*\*[ \t]*(?=\n|$)/g, '$1').replace(/^[ \t]*#{1,6}[ \t]+[^\n]*$/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1').replace(/^[ \t]*[-*][ \t]+/gm, '• ').replace(/\n{2,}/g, '\n').trim();
}

/** The last lines of something that grows. New ones glide in from below. */
function Tail({ children, value }: { children: ReactNode; value: string }) {
  const view = useRef<HTMLDivElement>(null);
  const glide = useRef<Glide>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = view.current!;
    setCut(element.scrollHeight > element.clientHeight + 1);
    if (!canAnimate()) { element.scrollTop = element.scrollHeight; return; }
    glide.current ??= new Glide(element, { taken: () => false });
    glide.current.follow();
  }, [value]);
  useEffect(() => () => glide.current?.stop(), []);
  return <div className="live-pane-view" ref={view} data-cut={cut || undefined}>{children}</div>;
}

function LiveThought({ text }: { text: string }) {
  const flowed = useFlow(text, true, true);
  return <Tail value={flowed}><p className="live-pane-thought">{flowed}</p></Tail>;
}

function LiveCode({ code, path }: { code: string; path?: string }) {
  const shown = tail(code);
  const { html } = useMemo(() => highlightCode(shown, path ? languageFromPath(path) : undefined, { cache: false }), [shown, path]);
  return <Tail value={shown}><pre className="live-pane-code"><code dangerouslySetInnerHTML={{ __html: html }} /></pre></Tail>;
}

function LiveOutput({ text }: { text: string }) {
  const [parser] = useState(() => new AccumulatedAnsiParser());
  const lines = parser.update(text);
  const end = lines[lines.length - 1]?.spans.some(span => span.text.trim()) ? lines.length : lines.length - 1;
  return <Tail value={text}><pre className="live-pane-code">{lines.slice(Math.max(0, end - LINES), end).map((line, index) => <div key={end - LINES + index}>
    {line.spans.length ? line.spans.map((span, part) => <span key={part} style={{ color: span.color, opacity: span.dim ? .7 : undefined, fontWeight: span.bold ? 600 : undefined }}>{span.text}</span>) : ' '}
  </div>)}</pre></Tail>;
}

/** What a running step is producing: the text it writes, or what it prints. */
function useStepContent(step: Step | undefined): { value: string; node: ReactNode } | undefined {
  const output = useToolOutput(step?.message.conversationId ?? '', step?.message.id ?? '');
  const process = step && processOfStep(step.message);
  const { snapshot } = useOwnedProcess(step?.message.conversationId ?? '', process?.own && process.running ? process.id : undefined);
  const request = step ? toolRecord(step.message).request : undefined;
  const editing = step?.words.kind === 'edit';
  const proposal = useMemo(() => editing && !output.written ? proposedChange(request?.arguments ?? {}) : undefined, [editing, output.written, request]);
  if (!step) return;
  const printed = snapshot?.output.map(frame => frame.text).join('') || [output.stdout, output.stderr].filter(text => text.trim()).join('\n');
  if (printed.trim()) return { value: printed, node: <LiveOutput key="output" text={printed} /> };
  // A change is announced by the text it adds. The row then counts the lines.
  const written = output.written || proposal?.content
    || proposal?.diffs.map(diff => diff.split('\n').filter(line => line[0] === '+').map(line => line.slice(1)).join('\n')).join('\n');
  // One line of a command is on the row already.
  if (!written?.trim() || step.words.mono && !written.trim().includes('\n')) return;
  const path = request?.arguments?.path;
  return { value: written, node: <LiveCode key="code" code={written} path={typeof path === 'string' ? path : step.words.mono ? 'command.sh' : undefined} /> };
}

/** What is being produced right now, under the newest row: a thought, the text of
 * a file, the output of a command. It shows the last lines, and folds away when
 * the step is over and its row says what came of it. Opening the row shows all. */
export function LivePane({ thought, step }: { thought?: Thought; step?: Step }) {
  const id = thought ? `thought-${thought.index}` : step?.key;
  const produced = useStepContent(thought ? undefined : step);
  const text = thought ? plainThought(thought.text) : '';
  const [waited, setWaited] = useState<string>();
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => setWaited(id), thought ? PATIENCE.thought : PATIENCE.step);
    return () => clearTimeout(timer);
  }, [id, !thought]);
  const content = !id || waited !== id ? undefined : thought ? text ? <LiveThought key={id} text={text} /> : undefined
    : produced && <div key={id}>{produced.node}</div>;
  const last = useRef<ReactNode>(null);
  if (content) last.current = content;
  const open = Boolean(content);
  const [present, setPresent] = useState(false);
  useEffect(() => {
    if (open) { setPresent(true); return; }
    const timer = setTimeout(() => { last.current = null; setPresent(false); }, FOLDING);
    return () => clearTimeout(timer);
  }, [open]);

  // The height follows the content, so a pane grows and folds instead of jumping.
  const frame = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  const shown = open || present;
  useLayoutEffect(() => {
    if (!frame.current || !body.current) return;
    const fit = () => { if (frame.current && body.current) frame.current.style.height = open ? `${body.current.offsetHeight}px` : '0px'; };
    fit();
    if (!open || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(body.current);
    return () => observer.disconnect();
  }, [open, shown]);
  // The row above and the status line already speak to screen readers.
  return shown ? <div className="live-pane" data-open={open} ref={frame} aria-hidden="true" data-testid="live-pane">
    <div className="live-pane-body" ref={body}>{content ?? last.current}</div>
  </div> : null;
}
