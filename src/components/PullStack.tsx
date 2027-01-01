import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Layers } from 'lucide-react';
import { useAutoSync } from '../lib/gitSync';
import { hostAction } from '../lib/repositoryHost';
import { above, below, stackOf } from '../lib/pullStack';
import type { GitHubListItem, GitHubListPage, GitPullRequestDetail } from '../lib/types';
import { itemState, StateIcon } from './GitHubDetail';
import { CheckMark } from './GitHubParts';

const PAGES = 4;

/** Open pull requests, up to a few hundred. Stacks are read from their branch names, so every host has them. */
export async function openPulls(root: string): Promise<GitHubListItem[]> {
  const all: GitHubListItem[] = [];
  let after: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const reply = await hostAction<GitHubListPage>(root, { action: 'ghPullRequests', state: 'open', ...(after && { after }) });
    all.push(...(reply.pullRequests ?? []));
    if (!reply.next) break;
    after = reply.next;
  }
  return all;
}

/** What is above and below one pull request. */
export function usePullStack(root: string, pr?: GitPullRequestDetail) {
  const [items, setItems] = useState<GitHubListItem[]>([]);
  // The page works without a stack, so a failure stays quiet.
  const load = useCallback(() => openPulls(root).then(setItems, () => {}), [root]);
  useEffect(() => { void load(); }, [load]);
  useAutoSync(load, 60_000);
  if (!pr) return { layers: [], below: undefined, above: [], items, load };
  const listed = items.find(item => item.number === pr.number);
  const self = { ...listed, ...pr, commentsCount: undefined, author: listed?.author } as GitHubListItem;
  const others = items.filter(item => item.number !== pr.number);
  return { layers: stackOf([self, ...others], self), below: below(others, self), above: above(others, self), items, load };
}

export function PullStack({ stack, number, onOpen }: { stack: ReturnType<typeof usePullStack>; number: number; onOpen?: (number: number) => void }) {
  if (!stack.layers.length) return null;
  const root = stack.layers[0].item;
  return <section className="gh-section gh-stacked" aria-label="Stack">
    <header><Layers size={15} aria-hidden="true" /> Stack <span>{stack.layers.length} open, merged from the bottom up</span></header>
    <ol>
      {[...stack.layers].reverse().map(({ item, level }) => <li key={item.number} aria-current={item.number === number || undefined}>
        <button type="button" disabled={item.number === number || !onOpen} onClick={() => onOpen?.(item.number)}>
          <i data-level={level} aria-hidden="true"><StateIcon pull state={itemState(item)} size={15} /></i>
          <span>{item.title} <small>#{item.number}</small></span>
          <CheckMark state={item.checks} />
          {item.number !== number && <ChevronRight size={14} aria-hidden="true" />}
        </button>
      </li>)}
      <li className="gh-stack-base"><code className="gh-branch">{root.baseRefName}</code></li>
    </ol>
  </section>;
}
