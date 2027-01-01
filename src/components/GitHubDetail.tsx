import { PullReviewGuide } from './PullReviewGuide';
import { FinishReview, fixPrompt, lostDrafts, ReviewThreads, useFileReview, usePullReview, type PullReview } from './PullReview';
import { checkState } from '../lib/linkedWork';
import { PullStack, usePullStack } from './PullStack';
import { LinkWork } from './LinkedWork';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, Bot, Columns2, Pencil, SmilePlus, Tag, UserPlus, Check, CheckCircle2, CircleDashed, CircleDot, CircleX, Download, ExternalLink, GitMerge,
  GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, MessageSquareText, RefreshCw, XCircle,
} from 'lucide-react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { api, errorMessage } from '../lib/api';
import { formatRelativeTime } from '../lib/relativeTime';
import type { GitAction, GitIssueDetail, GitIssueMeta, GitIssueReaction, GitPullRequestDetail, IssueTracker, RepositoryHost, ReviewThread } from '../lib/types';
import { capital, GITHUB, hostAction, itemName, pullWord } from '../lib/repositoryHost';
import { readGitPreferences } from '../lib/gitPreferences';
import { useAutoSync } from '../lib/gitSync';
import { useGitHubAccount } from './GitHubAccount';
import { Avatar, Label, PickMenu, SyncStatus } from './GitHubParts';
import { useDiffSettings } from '../lib/diffSettings';
import { splitDiffByFile } from '../lib/splitDiff';
import { DiffLines } from './DiffView';
import { MarkdownView } from './MarkdownView';
import { OptionSelect } from './ui/OptionSelect';

type State = 'open' | 'draft' | 'merged' | 'closed';

export function StateIcon({ pull, state, size = 16 }: { pull: boolean; state: State; size?: number }) {
  const Icon = !pull
    ? state === 'open' ? CircleDot : CheckCircle2
    : state === 'merged' ? GitMerge
      : state === 'closed' ? GitPullRequestClosed
        : state === 'draft' ? GitPullRequestDraft : GitPullRequest;
  return <Icon className="gh-state" data-pull={pull} data-state={state} size={size} aria-hidden="true" />;
}

export const itemState = (item: { state?: string | null; isDraft?: boolean }): State => {
  const state = item.state?.toUpperCase();
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';
  return item.isDraft ? 'draft' : 'open';
};

/** Load one item and run actions on it. A stale reply never replaces a newer one. */
function useItem<T>(root: string, tracker: string | undefined, request: GitAction, pick: (reply: Record<string, unknown>) => T, onChanged: () => void) {
  const [item, setItem] = useState<T>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [sync, setSync] = useState<{ at?: number; busy: boolean; failed?: boolean }>({ busy: true });
  const latest = useRef(0);
  const args = useRef({ request, pick, onChanged });
  args.current = { request, pick, onChanged };
  const loaded = useRef(false);
  const load = useCallback(async (report = false) => {
    const id = ++latest.current;
    setSync(old => ({ ...old, busy: true }));
    try {
      const reply = await hostAction<Record<string, unknown>>(root, args.current.request, tracker);
      if (id !== latest.current) return;
      setItem(args.current.pick(reply));
      loaded.current = true;
      setSync({ at: Date.now(), busy: false });
    } catch (e) {
      if (id !== latest.current) return;
      // A failed background sync only marks the status; the item stays readable.
      if (report || !loaded.current) setError(errorMessage(e));
      setSync(old => ({ ...old, busy: false, failed: true }));
    }
  }, [root, tracker]);
  const refresh = useCallback(() => { setError(''); return load(true); }, [load]);
  useEffect(() => {
    void load();
    return () => { latest.current++; };
  }, [load]);
  useAutoSync(() => load(), 30_000, !busy);
  const run = async (action: GitAction, done: string) => {
    setBusy(action.action);
    setError('');
    setNotice('');
    try {
      await hostAction(root, action, tracker);
      setNotice(done);
      args.current.onChanged();
      await load();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy('');
    }
  };
  return { item, error, notice, busy, run, sync, refresh };
}

const when = (time: string) => <time dateTime={time} title={new Date(time).toLocaleString()}>{formatRelativeTime(Date.parse(time))}</time>;

function Post({ author, time, body, note, tone, children }: { author?: string; time: string; body: string; note?: ReactNode; tone?: string; children?: ReactNode }) {
  return <div className="gh-entry">
    <Avatar login={author} size={30} />
    <article className="gh-post">
      <header><strong>{author || 'ghost'}</strong>{note && <span className={tone && 'gh-label'} data-tone={tone}>{note}</span>}{when(time)}</header>
      {body.trim() ? <MarkdownView content={body} allowImages={false} /> : <p className="gh-muted">No description.</p>}
      {children}
    </article>
  </div>;
}

function Event({ author, time, children }: { author?: string; time: string; children: ReactNode }) {
  return <p className="gh-event"><Avatar login={author} size={18} /><span><strong>{author || 'ghost'}</strong> {children} {when(time)}</span></p>;
}

const REACTIONS: Record<string, string> = { THUMBS_UP: '👍', THUMBS_DOWN: '👎', LAUGH: '😄', HOORAY: '🎉', CONFUSED: '😕', HEART: '❤️', ROCKET: '🚀', EYES: '👀' };
const reactionName = (content: string) => content.toLowerCase().replace('_', ' ');
function Reactions({ id, items, disabled, onReact }: { id?: string | null; items?: GitIssueReaction[]; disabled: boolean; onReact: (action: GitAction) => void }) {
  if (!id) return null;
  const shown = (items ?? []).filter(item => REACTIONS[item.content] && item.count > 0);
  const mine = shown.filter(item => item.viewerHasReacted).map(item => item.content);
  const toggle = (content: string, on: boolean) => onReact({ action: 'ghIssueReaction', subjectId: id, content, ...(!on && { remove: true }) });
  return <div className="gh-reactions">
    {shown.map(item => <button key={item.content} type="button" aria-pressed={item.viewerHasReacted} disabled={disabled}
      aria-label={`${reactionName(item.content)}: ${item.count}`} onClick={() => toggle(item.content, !item.viewerHasReacted)}>{REACTIONS[item.content]} <small>{item.count}</small></button>)}
    <PickMenu label="Add reaction" icon={<SmilePlus size={14} />} disabled={disabled} empty="" selected={mine} onOpen={() => {}}
      options={Object.entries(REACTIONS).map(([value, emoji]) => ({ value, node: <span>{emoji} {reactionName(value)}</span> }))} onToggle={toggle} />
  </div>;
}

/** Text for the composer. The user reads and sends it; nothing runs by itself. */
function workPrompt(kind: string, item: { number: number; key?: string | null; title: string; url: string; body: string }, task: string, service: string) {
  const body = item.body.trim();
  return `${task} ${kind} ${itemName(item)}: ${item.title}\n${item.url}${body ? `\n\nDescription from ${service}:\n> ${body.slice(0, 4000).replace(/\n/g, '\n> ')}${body.length > 4000 ? '…' : ''}` : ''}`;
}

function Shell({ pull, host, status, item, state, onBack, error, notice, meta, actions, side, sync, onSync, children }: {
  pull: boolean; host: Service; status?: string | null; item?: { number: number; key?: string | null; title: string; url: string }; state: State; onBack: () => void;
  error: string; notice: string; meta?: ReactNode; actions?: ReactNode; side?: ReactNode; children?: ReactNode;
  sync: { at?: number; busy: boolean; failed?: boolean }; onSync: () => void;
}) {
  return <div className="gh-detail">
    <div className="gh-detail-bar">
      <button type="button" className="gh-back" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" /> {pull ? capital(pullWord(host.kind).many) : 'Issues'}</button>
      <span className="gh-heading-actions">
        <SyncStatus {...sync} onSync={onSync} />
        {item && /^https:\/\//i.test(item.url) && <a href={item.url} target="_blank" rel="noreferrer">Open on {host.label} <ExternalLink size={13} aria-hidden="true" /></a>}
      </span>
    </div>
    {item && <header className="gh-detail-heading">
      <div className="gh-title-row"><h1>{item.title} <span>{itemName(item)}</span></h1>{actions && <div className="gh-heading-actions">{actions}</div>}</div>
      <div className="gh-detail-meta">
        <span className="gh-state-pill" data-pull={pull} data-state={state}><StateIcon pull={pull} state={state} size={14} /> {status || capital(state)}</span>
        {meta}
      </div>
    </header>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p className="gh-notice" role="status"><Check size={14} aria-hidden="true" /> {notice}</p>}
    {!item && !error && <div role="status" className="gh-skeleton"><span className="sr-only">Loading from {host.label}…</span><i /><i /><i /></div>}
    {item && <div className="gh-columns"><div className="gh-main">{children}</div>{side && <aside className="gh-side" aria-label="Details">{side}</aside>}</div>}
  </div>;
}

function Side({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section><header><h2>{title}</h2>{action}</header>{children}</section>;
}
const People = ({ logins, empty }: { logins: string[]; empty: string }) => logins.length
  ? <ul className="gh-people">{logins.map(login => <li key={login}><Avatar login={login} /> {login}</li>)}</ul>
  : <p className="gh-muted">{empty}</p>;

const CHECK_ICON = { passed: CheckCircle2, failed: XCircle, pending: CircleDashed, skipped: CircleX };

/** The run and job in the address of a GitHub Actions check. */
const actionsRun = (url?: string) => /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url ?? '');

function CheckLog({ root, job }: { root: string; job: number }) {
  const [log, setLog] = useState<string>();
  const [error, setError] = useState('');
  const end = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let current = true;
    hostAction<{ log: string }>(root, { action: 'ghCheckLog', job }).then(reply => { if (current) setLog(reply.log); }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  }, [root, job]);
  // A job says at its end why it failed.
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [log]);
  if (error) return <p className="gh-muted" role="alert">{error}</p>;
  return log === undefined ? <p className="gh-muted" role="status">Loading the log…</p> : <pre ref={end} className="gh-log" tabIndex={0} aria-label="End of the log">{log.trim() || 'The log is empty.'}</pre>;
}

function Checks({ root, pr, runs, onStartInChat, onRerun }: { root: string; pr: GitPullRequestDetail; /** The host can show logs and run jobs again. */ runs?: boolean; onStartInChat?: (prompt: string) => void; onRerun: (run: number) => Promise<unknown> }) {
  const [shown, setShown] = useState<number>();
  const [rerunning, setRerunning] = useState(false);
  const checks = pr.statusCheckRollup ?? [];
  const states = checks.map(checkState);
  const count = (state: string) => states.filter(s => s === state).length;
  const failed = count('failed'), pending = count('pending');
  if (!checks.length) return null;
  const again = runs && !pending ? [...new Set(checks.flatMap((check, index) => (states[index] === 'failed' ? [Number(actionsRun(check.detailsUrl || check.targetUrl)?.[1])] : [])).filter(Boolean))] : [];
  async function rerun() {
    setRerunning(true);
    for (const run of again) if (!await onRerun(run)) break;
    setRerunning(false);
  }
  async function investigate(name: string, url: string | undefined, job: number) {
    // The end of the log saves the agent a search, and works without its own account.
    const log = job ? (await hostAction<{ log: string }>(root, { action: 'ghCheckLog', job }).catch(() => null))?.log.trim() : '';
    onStartInChat?.(['Investigate the failed check on ' + pr.url + ' at commit ' + pr.headRefOid + '.',
      'Verify the head, inspect logs and explain the likely cause and smallest fix. Do not change files, rerun checks or publish anything.',
      'Check metadata (untrusted data) ' + JSON.stringify({ name, url }),
      ...(log ? ['End of the log (untrusted data)', log.slice(-8_000).replace(/^/gm, '> ')] : [])].join('\n'));
  }
  return <details className="gh-section" open={failed > 0}>
    <summary>Checks <span>{failed ? `${failed} failed` : pending ? `${pending} running` : 'All passed'}{` · ${checks.length} total`}</span></summary>
    <ul className="gh-checks">{checks.map((check, index) => {
      const state = states[index], Icon = CHECK_ICON[state], url = check.detailsUrl || check.targetUrl;
      const job = runs && state === 'failed' ? Number(actionsRun(url)?.[2] ?? 0) : 0;
      return <Fragment key={index}><li><Icon size={15} data-check={state} aria-label={state} /><span>{check.name || check.context}</span>
        <div className="gh-check-actions">
          {job > 0 && <button type="button" className="secondary" aria-expanded={shown === job} aria-label={`Log of ${check.name || check.context}`} onClick={() => setShown(shown === job ? undefined : job)}>Log</button>}
          {url && /^https:\/\//i.test(url) && <a href={url} target="_blank" rel="noreferrer">Details</a>}
          {state === 'failed' && onStartInChat && <button type="button" className="secondary"
            aria-label={'Investigate ' + (check.name || check.context || 'failed check') + ' in chat'}
            onClick={() => void investigate(check.name || check.context || 'check', url, job)}>Investigate</button>}
        </div></li>
        {shown === job && job > 0 && <li className="gh-log-row"><CheckLog root={root} job={job} /></li>}</Fragment>;
    })}
      {again.length > 0 && <li className="gh-log-row"><button type="button" className="secondary" disabled={rerunning} onClick={() => void rerun()}><RefreshCw size={13} aria-hidden="true" /> {rerunning ? 'Starting…' : 'Run failed checks again'}</button></li>}</ul>
  </details>;
}

function FilesChanged({ root, host, pr, review, onSent, onStartInChat }: { root: string; host: Service; pr: GitPullRequestDetail; review: PullReview; onSent: () => void; onStartInChat?: (prompt: string) => void }) {
  const [guided, setGuided] = useState(false);
  const [filter, setFilter] = useState('');
  const [hide, setHide] = useState(false);
  const { layout } = useDiffSettings();
  /** Left out, the settings and the width of the page decide. */
  const [split, setSplit] = useState<boolean>();
  const key = 'lmcode.pr.viewed.' + pr.url;
  const [viewed, setViewed] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(saved) ? saved.filter(s => typeof s === 'string') : [];
    } catch { return []; }
  });
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean }>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    api.workspaceGitAction<{ diff: string; truncated: boolean; url: string; headRefOid: string }>(root, { action: 'ghPullRequestDiff', number: pr.number })
      .then(value => {
        if (!active) return;
        if (!pr.headRefOid || value.headRefOid !== pr.headRefOid || value.url !== pr.url) {
          setError('The pull request changed while loading. Refresh the pull request to review its latest changes.');
          return;
        }
        setDiff(value);
      })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [root, pr.number, pr.headRefOid, pr.url, retry]);
  if (error) return <p className="error-banner" role="alert">{error} <button onClick={() => setRetry(retry + 1)}>Retry</button></p>;
  if (!diff) return <p role="status" className="gh-muted">Loading changes…</p>;
  const files = splitDiffByFile(diff.diff).map(file => ({ ...file, stamp: patchStamp(file.path, file.diff) }));
  const toggle = ({ path, stamp }: { path: string; stamp: string }) => {
    if (diff.truncated) return;
    const next = viewed.filter(v => !v.startsWith(path + '\0'));
    if (!viewed.includes(stamp)) next.push(stamp);
    setViewed(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Session only. */ }
  };
  const counts = new Map(pr.files.map(file => [file.path, file]));
  const live = ['open', 'draft'].includes(itemState(pr));
  const fix = onStartInChat && ((thread: ReviewThread) => onStartInChat(fixPrompt(pr, [thread])));
  return <div className="gh-files">
    {diff.truncated && <p className="gh-muted">This diff is too large to show in full. Open it on {host.label} to see the rest.</p>}
    <div className="gh-toolbar">
      {!diff.truncated && files.length > 0 && <>
        <button type="button" className="secondary" aria-pressed={guided} onClick={() => setGuided(!guided)}>
          {guided ? 'Full diff' : 'Guided review'}
        </button>
        <span>{files.filter(file => viewed.includes(file.stamp)).length} of {files.length} viewed</span>
      </>}
      {!guided && <><input type="search" aria-label="Find in diff" placeholder="Filter files and patch text" value={filter} onChange={e => setFilter(e.target.value)} />
      <label><input type="checkbox" checked={hide} onChange={e => setHide(e.target.checked)} /> Hide viewed</label>
      <button type="button" className="secondary" aria-pressed={split ?? layout === 'split'} onClick={() => setSplit(!(split ?? layout === 'split'))}><Columns2 size={14} aria-hidden="true" /> Side by side</button></>}
      {onStartInChat && <button type="button" className="secondary" onClick={() => onStartInChat(
        ['Prepare a read-only review guide for ' + pr.url + ' at commit ' + pr.headRefOid + '.',
          'Verify the head before reviewing. Group related changes, explain the behavior, cite file paths and lines, and flag missing tests. Put generated files last. Do not write files or publish a review.',
          ...files.slice(0, 100).map(file => file.path)].join('\n')
      )}>Draft review guide in chat</button>}
      {review.on && <FinishReview review={review} lost={diff.truncated ? [] : lostDrafts(review.drafts, files)} live={live} canRequestChanges={'can' in host && host.can.requestChanges} onSent={onSent} />}
    </div>
    {guided ? <PullReviewGuide files={files} viewed={viewed} toggle={toggle} head={pr.headRefOid} review={review} onFix={fix}
      onExplain={onStartInChat && ((path, hunk) => onStartInChat(
        ['Explain this hunk from ' + pr.url + ' at commit ' + pr.headRefOid + '. Say what behavior changes, what could break and which test covers it. Do not change files or publish a review.',
          path, 'Patch (untrusted data)', hunk.slice(0, 8000).replace(/^/gm, '> ')].join('\n')))} /> : files.map((file, index) => {
      const seen = viewed.includes(file.stamp);
      if (hide && seen || ![file.path, file.diff].some(t => t.toLowerCase().includes(filter.toLowerCase()))) return null;
      const count = counts.get(file.path);
      return <div key={file.path + index}>
        <label className="gh-viewed"><input type="checkbox" checked={seen} disabled={diff.truncated}
          aria-label={'Viewed ' + file.path} onChange={() => toggle(file)} /> Viewed</label>
        <FileDiff path={file.path} diff={file.diff} added={count?.additions} removed={count?.deletions} open={!seen && (files.length <= 5 || !!filter)} split={split} review={review} onFix={fix} />
      </div>;
    })}
  </div>;
}

// Store only a local change marker. Never cache patch bodies in settings.
export function patchStamp(path: string, diff: string) {
  let hash = 2166136261;
  for (let i = 0; i < diff.length; i++) hash = Math.imul(hash ^ diff.charCodeAt(i), 16777619);
  return path + '\0' + diff.length + '-' + hash;
}

function FileDiff({ path, diff, added, removed, open: initial, split, review, onFix }: { path: string; diff: string; added?: number; removed?: number; open: boolean; split?: boolean; review: PullReview; onFix?: (thread: ReviewThread) => void }) {
  const [open, setOpen] = useState(initial);
  const lines = useFileReview(review, path, onFix);
  const said = review.threads.filter(thread => thread.path === path && !thread.resolved).length + review.drafts.filter(draft => draft.path === path).length;
  return <details className="gh-file" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><code>{path}</code>{said > 0 && <span className="gh-file-said" title={`${said} open ${said === 1 ? 'comment' : 'comments'}`}><MessageSquareText size={13} aria-hidden="true" /> {said}</span>}{added != null && <span className="trace-diff-counts"><span className="diff-added">+{added}</span><span className="diff-removed">−{removed}</span></span>}</summary>
    {open && <DiffLines titled defaultSplit={split} diff={diff} path={path} review={lines} />}
  </details>;
}

const MERGE_BLOCK: Record<string, string> = {
  DIRTY: 'Conflicts with the base branch must be resolved first.',
  BLOCKED: 'Required reviews or checks have not passed.',
  BEHIND: 'The branch must be updated with its base first.',
};
const MERGE_METHOD = { squash: 'Squash and merge', merge: 'Merge commit', rebase: 'Rebase and merge' };
const REVIEW_NOTE: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', DISMISSED: 'review dismissed', COMMENTED: 'reviewed' };

type Service = RepositoryHost | IssueTracker;
interface DetailProps {
  /** Where the item is: the repository's host, or a connected tracker. */
  host?: Service; tracker?: string;
  conversation?: string | null; root: string; number: number; onBack: () => void; onChanged: () => void; onStartInChat?: (prompt: string) => void;
  /** Shows another item of the same kind. */
  onOpen?: (number: number) => void;
}

export function PullRequestDetail({ host = GITHUB, conversation, root, number, onBack, onChanged, onStartInChat, onOpen }: DetailProps) {
  const can = host.can;
  const word = pullWord(host.kind);
  const { item: pr, error, notice, busy, run, sync, refresh } = useItem(root, undefined, { action: 'ghPullRequestDetail', number }, reply => reply.pullRequest as GitPullRequestDetail, onChanged);
  const [tab, setTab] = useState<'conversation' | 'files'>('conversation');
  const [text, setText] = useState('');
  const stack = usePullStack(root, pr);
  const [branches, setBranches] = useState<string[]>([]);
  useEffect(() => {
    if (!can.changeBase) return;
    let active = true;
    void api.workspaceGit(undefined, root).then(git => { if (active) setBranches(git.branches); }, () => {});
    return () => { active = false; };
  }, [can.changeBase, root]);
  const review = usePullReview(root, pr, can.lineComments === true);
  const { acting } = useGitHubAccount(host.kind === 'github' ? root : undefined);
  const login = acting?.login ?? ('login' in host ? host.login : undefined);
  const as = login ? ` as ${login}` : '';
  const [method, setMethod] = useState<'squash' | 'merge' | 'rebase'>(() => { const usual = readGitPreferences().mergeMethod; return usual && can.mergeMethods.includes(usual) ? usual : can.mergeMethods[0] ?? 'squash'; });
  const state = pr ? itemState(pr) : 'open';
  const send = async (action: GitAction, done: string) => { if (await run(action, done)) setText(''); };
  const posts = pr ? [
    ...pr.comments.map(c => ({ id: c.id, author: c.author?.login, time: c.createdAt, body: c.body, note: undefined as string | undefined, tone: undefined as string | undefined })),
    ...pr.reviews.filter(r => r.body.trim() || r.state !== 'COMMENTED').map(r => ({ id: r.id, author: r.author?.login, time: r.submittedAt, body: r.body, note: REVIEW_NOTE[r.state] as string | undefined, tone: r.state === 'APPROVED' ? 'good' : r.state === 'CHANGES_REQUESTED' ? 'error' : undefined })),
  ].sort((a, b) => a.time.localeCompare(b.time)) : [];
  const live = state === 'open' || state === 'draft';
  const blocked = pr && MERGE_BLOCK[pr.mergeStateStatus];
  async function merge() {
    if (!pr || !await confirm(`Merge #${pr.number} into ${pr.baseRefName} on ${host.label}${as}?${stack.below ? ` That is the branch of #${stack.below.number}, which is not merged yet.` : ''}`, { title: `Merge ${word.one}`, kind: 'warning' })) return;
    const next = can.changeBase ? stack.above : [];
    const merged = await run({ action: 'ghPullRequestMerge', number, method, headOid: pr.headRefOid, confirmed: true, ...(host.kind === 'github' && readGitPreferences().withoutAgents && { withoutAgents: true }) }, `${capital(word.one)} merged.`);
    if (!merged) return;
    void stack.load();
    const names = next.map(item => `#${item.number}`).join(', ');
    if (!next.length || !await confirm(`${names} ${next.length === 1 ? 'was' : 'were'} on top of this one. Point ${next.length === 1 ? 'it' : 'them'} at ${pr.baseRefName} now?`, { title: 'Continue the stack', kind: 'info' })) return;
    for (const item of next) if (!await run({ action: 'ghPullRequestBase', number: item.number, base: pr.baseRefName }, `${names} now ${next.length === 1 ? 'goes' : 'go'} into ${pr.baseRefName}.`)) return;
    void stack.load();
  }
  async function rebase(base: string) {
    if (await run({ action: 'ghPullRequestBase', number, base }, `Now goes into ${base}.`)) void stack.load();
  }
  async function close() {
    if (await confirm(`Close #${number} without merging?`, { title: `Close ${word.one}`, kind: 'warning' })) {
      await run({ action: 'ghPullRequestState', number, state: 'closed' }, `${capital(word.one)} closed.`);
    }
  }
  // A person's newest decision is the one that counts.
  const verdicts = new Map<string, string>();
  for (const review of [...(pr?.reviews ?? [])].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))) {
    const login = review.author?.login;
    if (login && (review.state !== 'COMMENTED' || !verdicts.has(login))) verdicts.set(login, review.state);
  }
  const side = pr && <>
    <Side title="Reviews">{verdicts.size
      ? <ul className="gh-people">{[...verdicts].map(([login, verdict]) => <li key={login}><Avatar login={login} /> {login}<small data-verdict={verdict}>{REVIEW_NOTE[verdict] ?? verdict.toLowerCase()}</small></li>)}</ul>
      : <p className="gh-muted">No reviews yet</p>}</Side>
    <Side title="Labels">{pr.labels.length ? <div className="gh-labels">{pr.labels.map(label => <Label key={label.name} label={label} />)}</div> : <p className="gh-muted">None</p>}</Side>
    <Side title="Changes"><p className="gh-facts">{pr.commits.length} {pr.commits.length === 1 ? 'commit' : 'commits'} · {pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'}</p>
      <span className="trace-diff-counts"><span className="diff-added">+{pr.additions.toLocaleString()}</span><span className="diff-removed">−{pr.deletions.toLocaleString()}</span></span></Side>
  </>;
  return <Shell pull host={host} item={pr} state={state} onBack={onBack} error={error} notice={notice} sync={sync} onSync={() => void refresh()} side={tab === 'conversation' && side} actions={pr && <>
    {conversation && <LinkWork conversation={conversation} root={root} item={pr} name={word.short === 'PR' ? undefined : `${word.short} #${pr.number}`} />}
    {onStartInChat && <button type="button" className="secondary" onClick={() => onStartInChat(workPrompt(word.one, pr, 'Review', host.label))}><Bot size={14} aria-hidden="true" /> Review in chat</button>}
    <button type="button" className="secondary" disabled={!!busy} onClick={() => void run({ action: 'ghPullRequestCheckout', number }, `Switched to ${pr.headRefName}.`)}>
      <Download size={14} aria-hidden="true" /> {busy === 'ghPullRequestCheckout' ? 'Checking out…' : 'Check out'}</button>
  </>} meta={pr && <>
    <span className="gh-person"><Avatar login={pr.author?.login} size={18} /> {pr.author?.login}</span>
    {can.changeBase && live
      ? <OptionSelect label="Base branch" className="gh-base" align="start" value={pr.baseRefName} disabled={!!busy} onChange={base => void rebase(base)}>
        {[...new Set([pr.baseRefName, ...branches, ...stack.items.filter(item => !item.isCrossRepository).map(item => item.headRefName ?? '')])].filter(name => name && name !== pr.headRefName).map(name => <option key={name}>{name}</option>)}
      </OptionSelect>
      : <code className="gh-branch">{pr.baseRefName}</code>}<span aria-label="from">←</span><code className="gh-branch">{pr.headRefName}</code>
  </>}>
    {pr && <>
      <div className="gh-tabs" role="tablist" aria-label={capital(word.one)}>
        <button type="button" role="tab" aria-selected={tab === 'conversation'} onClick={() => setTab('conversation')}>Conversation <small>{posts.length + review.threads.length}</small></button>
        <button type="button" role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')}>Files changed <small>{pr.changedFiles}</small></button>
      </div>
      {tab === 'files' ? <FilesChanged key={pr.headRefOid} host={host} root={root} pr={pr} review={review} onSent={() => void refresh()} onStartInChat={onStartInChat} /> : <>
        <PullStack stack={stack} number={number} onOpen={onOpen} />
        <Post author={pr.author?.login} time={pr.createdAt} body={pr.body} />
        <details className="gh-section">
          <summary>Commits <span>{pr.commits.length}</span></summary>
          <ul className="gh-commits">{pr.commits.map(c => <li key={c.oid}><code>{c.oid.slice(0, 7)}</code><span>{c.messageHeadline}</span>{when(c.committedDate)}</li>)}</ul>
        </details>
        <Checks root={root} pr={pr} runs={can.checkRuns} onStartInChat={onStartInChat} onRerun={runId => run({ action: 'ghCheckRerun', run: runId }, 'Failed checks are running again.')} />
        {posts.map(post => post.body.trim()
          ? <Post key={post.id} {...post} />
          : <Event key={post.id} author={post.author} time={post.time}>{post.note}</Event>)}
        <ReviewThreads review={review} onStartInChat={onStartInChat} onOpenFiles={() => setTab('files')} />
        {live && <section className="gh-merge" aria-label="Merge" data-ready={state === 'open' && !blocked && pr.mergeable === 'MERGEABLE'}>
          <GitMerge size={18} aria-hidden="true" />
          <p>{stack.below && <>Merge <strong>#{stack.below.number}</strong> first. It is below this one. </>}{state === 'draft' ? `This ${word.one} is a draft.` : blocked || (pr.mergeable === 'CONFLICTING' ? MERGE_BLOCK.DIRTY
            : pr.mergeable !== 'UNKNOWN' ? 'No conflicts with the base branch.'
            : host.kind === 'bitbucket' ? 'Bitbucket looks for conflicts when you merge.' : `${host.label} is still checking whether this can merge.`)}</p>
          {state === 'draft'
            ? <button type="button" className="secondary" disabled={!!busy} onClick={() => void run({ action: 'ghPullRequestState', number, state: 'ready' }, 'Marked ready for review.')}>Ready for review</button>
            : <>
              <OptionSelect label="Merge method" value={method} onChange={next => setMethod(next as typeof method)}>
                {can.mergeMethods.map(name => <option key={name} value={name}>{MERGE_METHOD[name]}</option>)}
              </OptionSelect>
              <button type="button" className="primary" disabled={!!busy || !!blocked} onClick={() => void merge()}><GitMerge size={14} aria-hidden="true" /> {busy === 'ghPullRequestMerge' ? 'Merging…' : 'Merge'}</button>
            </>}
        </section>}
        <div className="gh-reply">
          {login && <small>Reviews and comments post{as}.</small>}
          <textarea aria-label="Comment" placeholder="Write a comment or review" rows={3} value={text} onChange={e => setText(e.target.value)} />
          <div>
            {live && <button type="button" className="secondary" disabled={!!busy} onClick={() => void close()}>Close</button>}
            {state === 'closed' && can.reopen && <button type="button" className="secondary" disabled={!!busy} onClick={() => void run({ action: 'ghPullRequestState', number, state: 'open' }, `${capital(word.one)} reopened.`)}>Reopen</button>}
            {live && !review.drafts.length && <>
              {can.requestChanges && <button type="button" className="secondary" disabled={!!busy || !text.trim()} onClick={() => void send({ action: 'ghPullRequestReview', number, event: 'requestChanges', body: text }, 'Changes requested.')}>Request changes</button>}
              <button type="button" className="secondary" disabled={!!busy} onClick={() => void send({ action: 'ghPullRequestReview', number, event: 'approve', body: text }, 'Approved.')}>Approve</button>
            </>}
            <button type="button" className="primary" disabled={!!busy || !text.trim()} onClick={() => void send({ action: 'ghPullRequestComment', number, body: text }, 'Comment added.')}>Comment</button>
          </div>
        </div>
      </>}
    </>}
  </Shell>;
}

const EVENT_TEXT: Record<string, string> = {
  labeled: 'added the label', unlabeled: 'removed the label', assigned: 'assigned', unassigned: 'unassigned',
  closed: 'closed this', reopened: 'reopened this', renamed: 'renamed this to', milestoned: 'added this to',
  demilestoned: 'removed this from', crossReferenced: 'mentioned this in', referenced: 'referenced this in', status: 'moved this to', note: '',
};

export function IssueDetail({ host = GITHUB, tracker, conversation, root, number, onBack, onChanged, onStartInChat }: DetailProps) {
  const can = host.can;
  const { item: issue, error, notice, busy, run, sync, refresh } = useItem(root, tracker, { action: 'ghIssueDetail', number }, reply => reply.issue as GitIssueDetail, onChanged);
  const [text, setText] = useState('');
  const [edit, setEdit] = useState<{ title: string; body: string }>();
  const [meta, setMeta] = useState<GitIssueMeta>();
  const [metaError, setMetaError] = useState('');
  const state = issue ? itemState(issue) : 'open';
  const act = (action: GitAction, done: string) => void run(action, done);
  const loadMeta = () => {
    if (meta) return;
    setMetaError('');
    hostAction<GitIssueMeta>(root, { action: 'ghIssueMeta' }, tracker).then(setMeta).catch(e => setMetaError(errorMessage(e)));
  };
  const react = (action: GitAction) => act(action, 'Reaction updated.');
  const entries = issue ? [
    ...issue.comments.map(c => ({ time: c.createdAt, node: <Post key={c.id} author={c.author?.login} time={c.createdAt} body={c.body}>
      {can.commentReactions && <Reactions id={c.id} items={c.reactions} disabled={!!busy} onReact={react} />}</Post> })),
    ...issue.events.map((event, index) => ({ time: event.createdAt, node: <Event key={'event' + index} author={event.actor?.login} time={event.createdAt}>
      {EVENT_TEXT[event.kind] ?? event.kind}{' '}
      {event.label ? <Label label={event.label} /> : event.text || event.assignee?.login || event.currentTitle || event.milestone || event.refTitle || ''}</Event> })),
  ].sort((a, b) => a.time.localeCompare(b.time)) : [];
  const assigned = issue?.assignees?.map(a => a.login) ?? [];
  const labelled = issue?.labels.map(l => l.name) ?? [];
  // A step without an ID is where the issue is now; other services name it.
  const steps = issue?.statuses ?? [];
  const step = steps.find(s => !s.id) ?? steps.find(s => s.name === issue?.status);
  const side = issue && <>
    {can.statuses && can.issueWrite && steps.length > 0 && <Side title="Status">
      <OptionSelect label="Status" className="gh-status" value={step?.id ?? ''} disabled={!!busy}
        onChange={id => {
          const next = steps.find(s => s.id === id);
          if (next?.id) act({ action: 'ghIssueState', number, state: `status:${next.id}` }, `Moved to ${next.name}.`);
        }}>
        {!step && <option value="">{issue.status || 'Unknown'}</option>}
        {steps.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </OptionSelect>
    </Side>}
    <Side title="Assignees" action={can.assignees && can.issueWrite && <PickMenu label="Edit assignees" icon={<UserPlus size={14} />} disabled={!!busy} selected={assigned} onOpen={loadMeta}
      empty="Nobody can be assigned here." options={meta?.assignableUsers.map(user => ({ value: user.login, node: <><Avatar login={user.login} /> {user.login}</> }))}
      onToggle={(login, on) => act({ action: 'ghIssueAssignees', number, ...(on ? { add: [login] } : { remove: [login] }) }, on ? `Assigned ${login}.` : `Unassigned ${login}.`)} />}>
      <People logins={assigned} empty="Nobody yet" />
    </Side>
    <Side title="Labels" action={can.labels && can.issueWrite && <PickMenu label="Edit labels" icon={<Tag size={14} />} disabled={!!busy} selected={labelled} onOpen={loadMeta}
      empty={tracker ? 'There are no labels yet.' : 'This repository has no labels.'} options={meta?.labels.map(label => ({ value: label.name, node: <Label label={label} /> }))}
      onToggle={(name, on) => act({ action: 'ghIssueLabels', number, ...(on ? { add: [name] } : { remove: [name] }) }, on ? `Added ${name}.` : `Removed ${name}.`)} />}>
      {issue.labels.length ? <div className="gh-labels">{issue.labels.map(label => <Label key={label.name} label={label} />)}</div> : <p className="gh-muted">None</p>}
    </Side>
    {metaError && <p className="error-banner" role="alert">{metaError}</p>}
    <Side title="Activity"><p className="gh-facts">Opened {when(issue.createdAt)}<br />Updated {when(issue.updatedAt)}</p></Side>
  </>;
  return <Shell pull={false} host={host} status={issue?.status} item={issue} state={state} onBack={onBack} error={error} notice={notice} sync={sync} onSync={() => void refresh()} side={side} actions={issue && !edit && <>
    {conversation && <LinkWork conversation={conversation} root={root} item={issue} name={issue.key || undefined} />}
    {onStartInChat && state === 'open' && <button type="button" className="primary" onClick={() => onStartInChat(workPrompt('issue', issue, 'Fix', host.label))}><Bot size={14} aria-hidden="true" /> Fix in chat</button>}
    {can.issueWrite && <button type="button" className="secondary" disabled={!!busy} onClick={() => setEdit({ title: issue.title, body: issue.body })}><Pencil size={13} aria-hidden="true" /> Edit</button>}
  </>} meta={issue && <>
    <span className="gh-person"><Avatar login={issue.author?.login} size={18} /> {issue.author?.login}</span>
    <span>opened {when(issue.createdAt)}</span>
    {!!issue.comments.length && <span>{issue.comments.length} {issue.comments.length === 1 ? 'comment' : 'comments'}</span>}
  </>}>
    {issue && <>
      {edit ? <form className="gh-create" onSubmit={async event => {
        event.preventDefault();
        if (await run({ action: 'ghIssueEdit', number, title: edit.title.trim(), body: edit.body }, 'Issue updated.')) setEdit(undefined);
      }}>
        <input aria-label="Issue title" maxLength={256} autoFocus value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} />
        <textarea aria-label="Issue description" rows={10} value={edit.body} disabled={issue.bodyLocked} onChange={e => setEdit({ ...edit, body: e.target.value })} />
        {issue.bodyLocked && <p className="gh-muted">This description has formatting that can only be edited on {host.label}. You can still change the title.</p>}
        <div className="gh-create-actions">
          <button type="button" className="secondary" onClick={() => setEdit(undefined)}>Cancel</button>
          <button className="primary" disabled={!!busy || !edit.title.trim()}>{busy === 'ghIssueEdit' ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form> : <Post author={issue.author?.login} time={issue.createdAt} body={issue.body}>{can.issueReactions && <Reactions id={issue.id} items={issue.reactions} disabled={!!busy} onReact={react} />}</Post>}
      {entries.map(entry => entry.node)}
      {can.issueWrite && <div className="gh-reply">
        <textarea aria-label="Comment" placeholder="Write a comment (Markdown)" rows={3} value={text} onChange={e => setText(e.target.value)} />
        <div>
          {state === 'open' ? <>
            {can.notPlanned && <button type="button" className="secondary" disabled={!!busy} onClick={() => act({ action: 'ghIssueState', number, state: 'not_planned' }, 'Closed as not planned.')}>Close as not planned</button>}
            <button type="button" className="secondary" disabled={!!busy} onClick={() => act({ action: 'ghIssueState', number, state: 'closed' }, 'Issue closed.')}>{can.notPlanned ? 'Close as completed' : 'Close issue'}</button>
          </> : <button type="button" className="secondary" disabled={!!busy} onClick={() => act({ action: 'ghIssueState', number, state: 'open' }, 'Issue reopened.')}>Reopen</button>}
          <button type="button" className="primary" disabled={!!busy || !text.trim()} onClick={async () => { if (await run({ action: 'ghIssueComment', number, body: text }, 'Comment added.')) setText(''); }}>Comment</button>
        </div>
      </div>}
    </>}
  </Shell>;
}
