import { api } from './api';
import { readIssueSource } from './issueSource';
import { capital, hostAction, hostInfo, itemName, pullWord } from './repositoryHost';
import type { GitHubListPage, GitIssueDetail, GitPullRequestDetail } from './types';

/**
 * Other work a message is about. The composer attaches it as text, so an API
 * model and every connected agent can read it without a tool or an account.
 */
export type Reference =
  | { kind: 'thread'; id: string; title: string }
  | WorkReference;
/** `number` is not known to be an issue or a pull request yet. */
export interface WorkReference { kind: 'pull' | 'issue' | 'number'; root: string; number: number; title: string; name: string; service: string; tracker?: string }

const MAX_TEXT = 60_000;
const FRESH_MS = 60_000;

interface Work { at: number; items: WorkReference[]; service: string }
const lists = new Map<string, Promise<Work>>();
/** For tests, and when accounts change. */
export function forgetWork() { lists.clear(); }

async function load(root: string, search?: string): Promise<Work> {
  const { host, trackers } = await hostInfo(root);
  const chosen = readIssueSource(root);
  const tracker = trackers.find(item => item.id === chosen) ?? (host?.can.issues ? undefined : trackers[0]);
  const service = tracker?.label ?? host?.label ?? '';
  const ask = async (kind: 'pull' | 'issue') => {
    const able = kind === 'pull' ? host?.can.pulls : tracker?.can.issues ?? host?.can.issues;
    if (!able) return [];
    const page = await hostAction<GitHubListPage>(root, { action: kind === 'pull' ? 'ghPullRequests' : 'ghIssues', ...(search && { search, state: 'all' as const }) }, kind === 'issue' ? tracker?.id : undefined);
    return ((kind === 'pull' ? page.pullRequests : page.issues) ?? []).map(item => ({
      kind, root, number: item.number, title: item.title, name: itemName(item), service: kind === 'issue' ? service : host!.label, ...(kind === 'issue' && tracker && { tracker: tracker.id }),
    }));
  };
  // One of the two may be switched off in the repository.
  const found = await Promise.allSettled([ask('pull'), ask('issue')]);
  if (found.every(result => result.status === 'rejected')) throw (found[0] as PromiseRejectedResult).reason;
  return { at: Date.now(), service: host?.label ?? service, items: found.flatMap(result => (result.status === 'fulfilled' ? result.value : [])) };
}
async function loaded(root: string, search?: string): Promise<Work> {
  const key = `${root}\n${search ?? ''}`;
  const known = lists.get(key);
  if (known) {
    const work = await known.catch(() => null);
    if (work && Date.now() - work.at < FRESH_MS) return work;
  }
  const next = load(root, search);
  lists.set(key, next);
  if (lists.size > 40) lists.delete(lists.keys().next().value!);
  return next;
}

/** Open issues and pull requests for `#`. The host is only searched for words the first page does not have. */
export async function findWork(root: string, query: string, limit = 8): Promise<WorkReference[]> {
  const text = query.toLowerCase().replace(/^#/, '');
  const { items, service } = await loaded(root);
  const pick = (from: typeof items) => from.filter(item => String(item.number).startsWith(text) || item.name.toLowerCase().replace(/^#/, '').startsWith(text) || text.split(/[-_]+/).every(word => item.title.toLowerCase().includes(word)))
    .sort((a, b) => Number(String(b.number) === text) - Number(String(a.number) === text) || b.number - a.number);
  const near = pick(items);
  if (/^\d+$/.test(text)) {
    // Closed work is not in the list, but its number can still be meant.
    return [...near, ...(near.some(item => String(item.number) === text) || !service ? [] : [{ kind: 'number' as const, root, number: Number(text), title: 'Look up this number', name: `#${text}`, service }])].slice(0, limit);
  }
  if (text.length < 3 || near.length >= limit) return near.slice(0, limit);
  const more = (await loaded(root, text.replace(/[-_]+/g, ' ')).catch(() => null))?.items ?? [];
  const seen = new Set(near.map(item => `${item.kind}${item.number}`));
  return [...near, ...more.filter(item => !seen.has(`${item.kind}${item.number}`))].slice(0, limit);
}

const day = (time: string) => time.slice(0, 10);
const said = (who: string | undefined, time: string, body: string, note = '') => `${who ?? 'Someone'}${note}, ${day(time)}:\n${body.trim()}`;

export function pullText(pr: GitPullRequestDetail, service: string, word = 'Pull request'): string {
  const talk = [
    ...(pr.comments ?? []).filter(item => item.body.trim()).map(item => ({ time: item.createdAt, text: said(item.author?.login, item.createdAt, item.body) })),
    ...(pr.reviews ?? []).filter(item => item.body.trim()).map(item => ({ time: item.submittedAt, text: said(item.author?.login, item.submittedAt, item.body, ` (${item.state.toLowerCase().replace(/_/g, ' ')})`) })),
  ].sort((a, b) => a.time.localeCompare(b.time)).map(item => item.text);
  return bounded([
    `${word} #${pr.number} on ${service}: ${pr.title}\n${pr.url}\nState: ${pr.isDraft ? 'draft' : pr.state.toLowerCase()}. ${pr.headRefName} into ${pr.baseRefName}. +${pr.additions} −${pr.deletions} in ${pr.changedFiles} ${pr.changedFiles === 1 ? 'file' : 'files'}.`,
    pr.body.trim() && `Description:\n${pr.body.trim()}`,
    pr.files?.length && `Changed files:\n${pr.files.slice(0, 200).map(file => `- ${file.path} (+${file.additions} −${file.deletions})`).join('\n')}`,
  ], talk);
}
export function issueText(issue: GitIssueDetail, service: string): string {
  return bounded([
    `Issue ${itemName(issue)} on ${service}: ${issue.title}\n${issue.url}\nState: ${issue.state?.toLowerCase() ?? 'open'}.${issue.labels?.length ? ` Labels: ${issue.labels.map(label => label.name).join(', ')}.` : ''}`,
    issue.body.trim() && `Description:\n${issue.body.trim()}`,
  ], (issue.comments ?? []).filter(item => item.body.trim()).map(item => said(item.author?.login, item.createdAt, item.body)));
}
/** Keeps the start and the newest comments. */
function bounded(parts: (string | number | false | undefined | null)[], talk: string[]) {
  const head = parts.filter(Boolean).join('\n\n').slice(0, MAX_TEXT);
  const kept: string[] = [];
  let room = MAX_TEXT - head.length;
  for (const text of [...talk].reverse()) {
    if (text.length > room) break;
    room -= text.length;
    kept.unshift(text);
  }
  const left = talk.length - kept.length;
  return [head, talk.length > 0 && `Comments:${left ? ` (${left} earlier left out)` : ''}`, ...kept].filter(Boolean).join('\n\n');
}

const fileName = (text: string) => `${text.replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 80).trim()}.md`;

/** What gets attached for a reference, read when it is chosen. */
export async function referenceFile(reference: Reference): Promise<File> {
  const file = (name: string, text: string) => new File([text], fileName(name), { type: 'text/markdown' });
  if (reference.kind === 'thread') return file(`Thread ${reference.title}`, await api.threadReference(reference.id));
  const { root, number, service, tracker } = reference;
  const pull = async () => {
    const { pullRequest } = await hostAction<{ pullRequest: GitPullRequestDetail }>(root, { action: 'ghPullRequestDetail', number });
    const word = pullWord((await hostInfo(root)).host?.kind);
    return file(`${word.short} ${number} ${pullRequest.title}`, pullText(pullRequest, service, capital(word.one)));
  };
  const issue = async () => {
    const reply = await hostAction<{ issue: GitIssueDetail }>(root, { action: 'ghIssueDetail', number }, tracker);
    return file(`Issue ${itemName(reply.issue).replace('#', '')} ${reply.issue.title}`, issueText(reply.issue, service));
  };
  if (reference.kind === 'pull') return pull();
  if (reference.kind === 'issue') return issue();
  return pull().catch(issue);
}
