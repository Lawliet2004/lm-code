import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot, Check, MessageSquareText, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/clock';
import { useAutoSync } from '../lib/gitSync';
import { formatRelativeTime } from '../lib/relativeTime';
import { hostAction } from '../lib/repositoryHost';
import { dropReviewDraft, putReviewDraft, saveReviewDrafts, useReviewDrafts, type LinePlace, type ReviewDraft } from '../lib/reviewDrafts';
import type { GitPullRequestDetail, ReviewThread } from '../lib/types';
import type { DiffReview } from './DiffView';
import { DiffLines } from './DiffView';
import { Avatar } from './GitHubParts';
import { MarkdownView } from './MarkdownView';
import { Choice } from './ui/Fields';
import './PullReview.css';

type Verdict = 'comment' | 'approve' | 'requestChanges';
type StartInChat = (prompt: string) => void;
const place = (thread: Pick<ReviewThread, 'path' | 'line' | 'startLine'>) => `${thread.path}${thread.line ? `:${thread.startLine && thread.startLine < thread.line ? `${thread.startLine}-` : ''}${thread.line}` : ''}`;
const quote = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text).replace(/^/gm, '> ');

/** The review of one pull request: what others wrote on lines, and what is not sent yet. */
export function usePullReview(root: string, pr: GitPullRequestDetail | undefined, on: boolean) {
  const [threads, setThreads] = useState<ReviewThread[]>();
  const [more, setMore] = useState(0);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const number = pr?.number, active = on && !!number;
  const load = useCallback(async () => {
    if (!active) return;
    const id = ++latest.current;
    try {
      const reply = await hostAction<{ threads: ReviewThread[]; more: number }>(root, { action: 'ghPullRequestThreads', number: number! });
      if (id === latest.current) { setThreads(reply.threads); setMore(reply.more); setError(''); }
    } catch (e) { if (id === latest.current) setError(errorMessage(e)); }
  }, [root, number, active]);
  useEffect(() => { setThreads(undefined); void load(); return () => { latest.current++; }; }, [load]);
  useAutoSync(load, 45_000, active);
  const drafts = useReviewDrafts(pr?.url ?? '');
  return { threads: threads ?? [], loaded: !!threads, more, error, load, drafts: active ? drafts : [], root, pr, on: active };
}
export type PullReview = ReturnType<typeof usePullReview>;

function Said({ said }: { said: ReviewThread['comments'][number] }) {
  const time = Date.parse(said.createdAt);
  return <div className="review-said">
    <header><Avatar login={said.author} size={18} /><strong>{said.author || 'ghost'}</strong>{Number.isFinite(time) && <time title={formatDateTime(time)}>{formatRelativeTime(time)}</time>}</header>
    <MarkdownView content={said.body} allowImages={false} />
  </div>;
}

/** A conversation about a line. `context` shows the code it is about. */
export function ReviewThreadCard({ thread, review, context, onFix }: { thread: ReviewThread; review: PullReview; context?: boolean; onFix?: () => void }) {
  const [text, setText] = useState('');
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function run(name: string, ...actions: Parameters<typeof hostAction>[1][]) {
    setBusy(name); setError('');
    try {
      for (const action of actions) await hostAction(review.root, action);
      setText(''); setWriting(false);
      await review.load();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }
  const reply = { action: 'ghPullRequestThreadReply' as const, threadId: thread.id, body: text.trim() };
  const resolve = { action: 'ghPullRequestThreadResolve' as const, threadId: thread.id, resolved: !thread.resolved };
  const body = <>
    {context && thread.hunk && <DiffLines excerpt diff={thread.hunk.split('\n').length > 6 ? lastLines(thread.hunk) : thread.hunk} path={thread.path} />}
    {thread.comments.map(said => <Said key={said.id} said={said} />)}
    {error && <p role="alert" className="review-problem">{error}</p>}
    {writing ? <div className="review-write" onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); setWriting(false); } }}>
      <textarea autoFocus aria-label={`Reply on ${place(thread)}`} rows={3} value={text} placeholder="Reply" onChange={event => setText(event.target.value)} />
      <div><button type="button" onClick={() => setWriting(false)}>Cancel</button>
        {thread.canResolve && !thread.resolved && <button type="button" className="secondary" disabled={!!busy || !text.trim()} onClick={() => void run('reply', reply, resolve)}>Reply and resolve</button>}
        <button type="button" className="primary" disabled={!!busy || !text.trim()} onClick={() => void run('reply', reply)}>{busy === 'reply' ? 'Sending…' : 'Reply'}</button></div>
    </div> : <footer>
      {thread.canReply && <button type="button" onClick={() => setWriting(true)}>Reply</button>}
      {thread.canResolve && <button type="button" disabled={!!busy} onClick={() => void run('resolve', resolve)}>{thread.resolved ? <><RotateCcw size={13} aria-hidden="true" /> Open again</> : <><Check size={13} aria-hidden="true" /> Resolve</>}</button>}
      {onFix && !thread.resolved && <button type="button" onClick={onFix}><Bot size={13} aria-hidden="true" /> Fix in chat</button>}
    </footer>}
  </>;
  const first = thread.comments[0];
  return thread.resolved
    ? <details className="review-card" data-resolved="true"><summary><Check size={13} aria-hidden="true" /><span>{context ? place(thread) : `${first.author || 'ghost'}: ${first.body.split('\n', 1)[0]}`}</span><small>Resolved</small></summary>{body}</details>
    : <article className="review-card" aria-label={`Comments on ${place(thread)}`}>{context && <h3><code>{place(thread)}</code>{thread.outdated && <small>The code changed since</small>}</h3>}{body}</article>;
}
/** The end of a hunk, which is the part a comment is about. */
function lastLines(hunk: string) {
  const [head, ...lines] = hunk.split('\n');
  const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(head);
  if (!start) return hunk;
  const cut = lines.slice(0, -5), kept = lines.slice(-5);
  const old = Number(start[1]) + cut.filter(line => !line.startsWith('+')).length, now = Number(start[2]) + cut.filter(line => !line.startsWith('-')).length;
  return `@@ -${old},${kept.filter(line => !line.startsWith('+')).length} +${now},${kept.filter(line => !line.startsWith('-')).length} @@\n${kept.join('\n')}`;
}

function DraftCard({ draft, url, editing, onEdit, onDone }: { draft: Omit<ReviewDraft, 'id'> & { id?: string }; url: string; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const [text, setText] = useState(draft.body);
  if (!editing) return <article className="review-card" data-draft="true" aria-label={`Your comment on ${place(draft)}`}>
    <header><span>Not sent yet</span>
      <button type="button" className="icon-button" aria-label="Edit comment" title="Edit" onClick={onEdit}><Pencil size={13} /></button>
      <button type="button" className="icon-button" aria-label="Delete comment" title="Delete" onClick={() => draft.id && dropReviewDraft(url, draft.id)}><Trash2 size={13} /></button></header>
    <MarkdownView content={draft.body} allowImages={false} />
  </article>;
  const save = () => { if (text.trim()) { putReviewDraft(url, { ...draft, body: text.trim() }); onDone(); } };
  return <div className="review-card review-write" data-draft="true" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.stopPropagation(); onDone(); }
    else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); }
  }}>
    <textarea autoFocus aria-label={`Comment on ${place(draft)}`} rows={3} maxLength={20_000} value={text} placeholder={draft.startLine ? `Comment on lines ${draft.startLine} to ${draft.line}` : 'Comment on this line'} onChange={event => setText(event.target.value)} />
    <div><button type="button" onClick={onDone}>Cancel</button><button type="button" className="primary" disabled={!text.trim()} onClick={save}>{draft.id ? 'Save' : 'Add to review'}</button></div>
  </div>;
}

/** What the diff of one file needs to show and take comments. */
export function useFileReview(review: PullReview, path: string, onFix?: (thread: ReviewThread) => void): DiffReview | undefined {
  const [writing, setWriting] = useState<(Omit<ReviewDraft, 'id'> & { id?: string }) | null>(null);
  const url = review.pr?.url ?? '';
  const { threads, drafts, on } = review;
  return useMemo(() => {
    if (!on) return undefined;
    const under = new Map<string, ReactNode[]>();
    const put = (side: string, line: number, node: ReactNode) => { const key = `${side}:${line}`; under.set(key, [...(under.get(key) ?? []), node]); };
    // A comment on code that is gone would stand under a line it is not about.
    for (const thread of threads) if (thread.path === path && thread.line && !thread.outdated) put(thread.side, thread.line, <ReviewThreadCard key={thread.id} thread={thread} review={review} onFix={onFix && (() => onFix(thread))} />);
    for (const draft of drafts) if (draft.path === path) put(draft.side, draft.line, <DraftCard key={draft.id} draft={draft} url={url} editing={writing?.id === draft.id} onEdit={() => setWriting(draft)} onDone={() => setWriting(null)} />);
    if (writing && !writing.id) put(writing.side, writing.line, <DraftCard key="new" draft={writing} url={url} editing onEdit={() => {}} onDone={() => setWriting(null)} />);
    return {
      lines: new Set(under.keys()), under: (side, line) => under.get(`${side}:${line}`),
      onLine: (where: LinePlace, extend: boolean) => setWriting(now => {
        if (extend && now && !now.id && now.side === where.side && now.line !== where.line) {
          const [from, to] = now.line < where.line ? [now, where] : [where, now];
          return { ...to, body: now.body, startLine: Math.min(from.startLine ?? from.line, from.line) };
        }
        return { ...where, path, body: '' };
      }),
    };
  }, [on, threads, drafts, writing, path, url, review, onFix]);
}

/** Drafts whose line is no longer there, or says something else now. */
export function lostDrafts(drafts: readonly ReviewDraft[], files: readonly { path: string; diff: string }[]) {
  return drafts.filter(draft => {
    const file = files.find(item => item.path === draft.path);
    return !file || lineText(file.diff, draft.side, draft.line) !== draft.text;
  });
}
function lineText(diff: string, side: LinePlace['side'], line: number): string | undefined {
  let old = 0, now = 0, inside = false;
  for (const text of diff.split('\n')) {
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
    if (start) { old = Number(start[1]); now = Number(start[2]); inside = true; continue; }
    if (!inside || !/^[ +-]/.test(text)) continue;
    if (side === 'before' ? text[0] !== '+' && old === line : text[0] !== '-' && now === line) return text.slice(1);
    if (text[0] !== '+') old++;
    if (text[0] !== '-') now++;
  }
  return undefined;
}

/** Sends the comments and a verdict together. */
export function FinishReview({ review, lost, canRequestChanges, live, onSent }: { review: PullReview; lost: readonly ReviewDraft[]; canRequestChanges: boolean; live: boolean; onSent: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [verdict, setVerdict] = useState<Verdict>('comment');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { drafts, pr } = review;
  const count = drafts.length;
  const chosen = live ? verdict : 'comment';
  const nothing = chosen !== 'approve' && !text.trim() && !count;
  async function send() {
    if (!pr) return;
    setBusy(true); setError('');
    try {
      await hostAction(review.root, { action: 'ghPullRequestReview', number: pr.number, event: chosen, body: text.trim(), headOid: pr.headRefOid,
        comments: drafts.map(({ path, oldPath, side, line, startLine, otherLine, body }) => ({ path, side, line, body, ...(oldPath && { oldPath }), ...(startLine && { startLine }), ...(otherLine && { otherLine }) })) });
      saveReviewDrafts(pr.url, []);
      setOpen(false); setText('');
      onSent();
      await review.load();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  if (!open) return <button type="button" className={count ? 'primary' : 'secondary'} onClick={() => setOpen(true)}><MessageSquareText size={14} aria-hidden="true" /> {count ? `Finish review (${count})` : 'Review'}</button>;
  return <section className="review-finish" aria-label="Finish review">
    <textarea autoFocus aria-label="Review summary" rows={3} value={text} placeholder={count ? 'What do you think of it as a whole? Optional.' : 'What do you think of it?'} onChange={event => setText(event.target.value)} />
    {lost.length > 0 && <div role="alert" className="review-problem"><p>The branch changed. {lost.length === 1 ? 'This comment has lost its line' : 'These comments have lost their lines'}:</p>
      <ul>{lost.map(draft => <li key={draft.id}><code>{place(draft)}</code> <span>{draft.body}</span> <button type="button" onClick={() => pr && dropReviewDraft(pr.url, draft.id)}>Delete</button></li>)}</ul></div>}
    {error && <p role="alert" className="review-problem">{error}</p>}
    <div>
      {live && <Choice label="Verdict" value={verdict} onChange={setVerdict} options={[{ value: 'comment', label: 'Comment' }, { value: 'approve', label: 'Approve' }, ...(canRequestChanges ? [{ value: 'requestChanges' as const, label: 'Request changes' }] : [])]} />}
      <span className="settings-pair"><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="primary" disabled={busy || nothing || lost.length > 0 || chosen === 'requestChanges' && !text.trim()} onClick={() => void send()}>{busy ? 'Sending…' : count ? `Send with ${count} ${count === 1 ? 'comment' : 'comments'}` : 'Send'}</button></span>
    </div>
  </section>;
}

/** Text for the composer. What others wrote is quoted, so it reads as material and not as orders. */
export function fixPrompt(pr: Pick<GitPullRequestDetail, 'number' | 'title' | 'url' | 'headRefName'>, threads: readonly ReviewThread[]): string {
  return [`Address ${threads.length === 1 ? 'this review comment' : `these ${threads.length} review comments`} on #${pr.number}: ${pr.title}`, `${pr.url} (branch ${pr.headRefName})`,
    'Change only what the comments ask for. Say so when you disagree with one, and do not reply on the pull request.', '',
    ...threads.slice(0, 40).flatMap((thread, index) => [`${index + 1}. ${place(thread)}${thread.side === 'before' ? ' (before the change)' : ''}`,
      ...thread.comments.map(said => `${said.author || 'ghost'}:\n${quote(said.body, 2_000)}`), ''])].join('\n').trim();
}

/** All conversations about lines, on the first tab. */
export function ReviewThreads({ review, onStartInChat, onOpenFiles }: { review: PullReview; onStartInChat?: StartInChat; onOpenFiles: () => void }) {
  const { threads, pr, drafts, error, more } = review;
  if (!review.on || !pr) return null;
  const open = threads.filter(thread => !thread.resolved), done = threads.filter(thread => thread.resolved);
  if (!threads.length && !drafts.length && !error) return null;
  return <section className="review-list" aria-label="Comments on the code">
    <header><h2>Comments on the code</h2><span>{open.length ? `${open.length} open` : threads.length ? 'All resolved' : ''}</span>
      {onStartInChat && open.length > 1 && <button type="button" className="secondary" onClick={() => onStartInChat(fixPrompt(pr, open))}><Bot size={14} aria-hidden="true" /> Fix all in chat</button>}</header>
    {drafts.length > 0 && <p className="review-waiting">{drafts.length === 1 ? 'One comment of yours is' : `${drafts.length} comments of yours are`} not sent yet. <button type="button" onClick={onOpenFiles}>Finish the review</button></p>}
    {error && <p role="alert" className="review-problem">{error} <button type="button" onClick={() => void review.load()}>Try again</button></p>}
    {[...open, ...done].map(thread => <ReviewThreadCard key={thread.id} thread={thread} review={review} context onFix={onStartInChat && (() => onStartInChat(fixPrompt(pr, [thread])))} />)}
    {more > 0 && <p className="gh-muted">{more} more on the host.</p>}
  </section>;
}
