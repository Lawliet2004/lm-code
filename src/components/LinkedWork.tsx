import { useState } from 'react';
import { linkName, pullSnapshot, setLink, useWorkLinks, type WorkLink } from '../lib/linkedWork';
import type { GitIssueDetail, GitPullRequestDetail } from '../lib/types';
import { errorMessage } from '../lib/api';

export function LinkWork({ conversation, root, item, name }: {
  conversation: string; root: string; name?: string; item: GitIssueDetail | GitPullRequestDetail;
}) {
  const [error, setError] = useState('');
  const link = useWorkLinks().find(l => l.conversation === conversation && l.url === item.url);
  const pull = 'headRefOid' in item;
  function update(watching: boolean, remove = false) {
    try {
      const state = 'headRefOid' in item ? pullSnapshot(item) : { state: item.state ?? '', summary: item.title, fingerprint: '' };
      setLink({ conversation, root, number: item.number, url: item.url, pull, watching, ...(name && { name }), ...state }, remove);
      setError('');
    } catch (e) { setError(errorMessage(e)); }
  }
  return <>
    <button type="button" className="secondary" onClick={() => update(false, !!link)}>{link ? 'Unlink thread' : 'Link to thread'}</button>
    {pull && item.state === 'OPEN' && <button type="button" className="secondary" onClick={() => update(!link?.watching)}>
      {link?.watching ? 'Stop watching' : 'Watch in thread'}
    </button>}
    {error && <span role="alert">{error}</span>}
  </>;
}
export function LinkedWork({ conversation, root }: { conversation: string; root: string }) {
  const links = useWorkLinks().filter(l => l.conversation === conversation);
  const [error, setError] = useState('');
  const update = (link: WorkLink, remove = false) => {
    try { setLink({ ...link, watching: !link.watching }, remove); }
    catch (e) { setError(errorMessage(e)); }
  };
  if (!links.length) return null;
  return <section className="thread-details-section">
    <div className="thread-details-section-head">Linked work</div>
    {links.map(link => <div className="linked-work-row" key={link.url}>
      <a title={link.url} href={/^https:\/\//i.test(link.url) ? link.url : undefined} target="_blank" rel="noreferrer">{linkName(link)} · {link.summary}</a>
      {link.pull && link.state === 'OPEN' && (link.watching || root === link.root) &&
        <button type="button" onClick={() => update(link)}>{link.watching ? 'Stop watching' : 'Watch'}</button>}
      <button type="button" onClick={() => update(link, true)}>Unlink</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
