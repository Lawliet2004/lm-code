import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import type { StorageReport } from '../lib/types';
import { historyTitle } from '../lib/threadTitle';
import { formatBytes } from '../lib/formatBytes';

const PAGE_SIZE = 30;

export default function StorageSettings() {
  const [report, setReport] = useState<StorageReport>();
  const [preview, setPreview] = useState<number>();
  const [artifactLimit, setArtifactLimit] = useState<number>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<string>();
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    let current = true;
    setBusy(true);
    setReview(undefined);
    setError('');
    api.storageUsage(preview)
      .then(next => { if (current) setReport(next); })
      .catch(err => { if (current) setError(errorMessage(err)); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [preview, revision]);

  async function apply(action: () => Promise<string>) {
    setBusy(true);
    setNotice('');
    setReview(undefined);
    try {
      setNotice(await action());
      setRevision(value => value + 1);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const keep = preview ?? report?.keep ?? 32;
  const disabled = busy || !!error;
  const rows = report?.conversations ?? [];
  const visible = rows.filter(row => historyTitle(row.title).toLowerCase().includes(filter.trim().toLowerCase()));
  const total = rows.reduce((sum, item) => sum + item.messages + item.artifacts + item.snapshots, 0);

  return (
    <div className="settings-page" aria-busy={busy}>
      <div className="page-heading">
        <h1>Storage</h1>
        <p>Review messages, tool artifacts and file checkpoints by thread. Shared files count in each checkpoint, so disk usage can be lower.</p>
      </div>
      {error && <div role="alert" className="preference-row">
        <span>{error}</span>
        <button type="button" className="secondary" disabled={busy} onClick={() => setRevision(n => n + 1)}>Reload preview</button>
      </div>}
      {notice && <p role="status" className="catalog-notice">{notice}</p>}
      {busy && <p role="status">Updating storage…</p>}
      {report && <>
        <section className="preference-section" aria-label="Search cache">
          <div className="preference-group"><div className="preference-row">
            <div className="preference-copy">
              <span className="preference-title">Message search index</span>
              <span className="preference-desc">Free space for SQLite to reuse. Messages stay intact. The next indexed search rebuilds the cache.</span>
            </div>
            <button className="secondary" disabled={disabled} onClick={() => void apply(async () => {
              await api.clearSearchCache();
              return 'Search cache cleared.';
            })}>Clear search cache</button>
          </div></div>
        </section>
        <section className="preference-section" aria-label="Tool artifact retention">
          <div className="preference-group">
            <div className="preference-row">
              <div className="preference-copy">
                <label className="preference-title" htmlFor="artifact-limit">Tool artifacts per thread</label>
                <span className="preference-desc">On the next artifact write, older tool outputs over this limit are permanently removed. Messages, compaction archives and the newest output are protected, so usage can exceed the limit.</span>
              </div>
              <select id="artifact-limit" disabled={disabled} value={artifactLimit ?? report.artifactLimitMib}
                onChange={event => setArtifactLimit(Number(event.target.value))}>
                {[64, 128, 256, 512, 1024].map(mib => <option key={mib} value={mib}>{mib} MiB</option>)}
              </select>
            </div>
            {artifactLimit !== undefined && artifactLimit !== report.artifactLimitMib && <div className="preference-row">
              <span className="preference-desc">{rows.filter(row => row.artifacts > artifactLimit * 1048576).length} threads currently exceed this limit.</span>
              <button className="secondary" disabled={disabled} onClick={() => void apply(async () => {
                await api.saveArtifactRetention(artifactLimit);
                setArtifactLimit(undefined);
                return 'Artifact limit saved.';
              })}>Save artifact limit</button>
            </div>}
          </div>
        </section>
        <section className="preference-section" aria-labelledby="retention-heading">
          <div className="preference-section-heading"><h2 id="retention-heading">Checkpoint retention</h2></div>
          <div className="preference-group">
            <div className="preference-row">
              <div className="preference-copy">
                <label className="preference-title" htmlFor="preview-keep">Keep newest per thread</label>
                <span className="preference-desc">Currently keeping {report.keep}. Select a limit to preview cleanup below. Checkpoints used by staged reverts stay protected.</span>
              </div>
              <select id="preview-keep" disabled={disabled} value={keep} onChange={event => {
                setPreview(Number(event.target.value));
                setNotice('');
              }}>
                {[1, 5, 10, 32, 64].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            {keep !== report.keep && <div className="preference-row">
              <span className="preference-desc">Saving applies this limit to all threads. Older checkpoints will be removed automatically when each thread next creates a checkpoint.</span>
              <button type="button" className="secondary" disabled={disabled} onClick={() => void apply(async () => {
                await api.saveSnapshotRetention(keep);
                return 'Checkpoint limit saved.';
              })}>Save limit</button>
            </div>}
            {report.pending > 0 && <div className="preference-row">
              <span className="preference-desc">{report.pending} files still pending cleanup. Shared files are always preserved.</span>
              <button type="button" className="secondary" disabled={disabled} onClick={() => void apply(async () => {
                const pending = await api.retrySnapshotCleanup();
                return pending ? 'Some files are still in use or unavailable. Try again later.' : 'File cleanup complete.';
              })}>Retry cleanup</button>
            </div>}
          </div>
        </section>
        <section className="preference-section" aria-labelledby="storage-conversations">
          <div className="preference-section-heading">
            <h2 id="storage-conversations">Threads · {formatBytes(total)}</h2>
            <p>Cleanup removes older checkpoints in one thread. Messages, tool artifacts and workspace files stay intact.</p>
          </div>
          <div className="preference-group">
            <div className="preference-row preference-row-block">
              <input type="search" value={filter} placeholder="Find a thread" aria-label="Find a thread"
                onChange={event => { setFilter(event.target.value); setLimit(PAGE_SIZE); setReview(undefined); }} />
            </div>
            {visible.slice(0, limit).map(row => {
              const count = row.removable.length;
              const label = historyTitle(row.title.trim()) || 'Untitled thread';
              return <div key={row.id} className="preference-row" role="group" aria-label={label}>
                <div className="preference-copy">
                  <span className="preference-title" style={{ overflowWrap: 'anywhere' }}>{label}</span>
                  <span className="preference-desc">Messages {formatBytes(row.messages)} · Artifacts {formatBytes(row.artifacts)} · Checkpoints ({row.count}) {formatBytes(row.snapshots)}</span>
                  {review === row.id && <span className="preference-desc" role="alert">
                    Permanently remove {count} older {count === 1 ? 'checkpoint' : 'checkpoints'} from this thread? This cannot be undone.
                  </span>}
                </div>
                {count > 0 && (review === row.id ? <>
                  <button type="button" className="secondary" onClick={() => setReview(undefined)}>Cancel</button>
                  <button type="button" className="secondary danger" disabled={disabled} onClick={() => void apply(async () => {
                    const removed = await api.cleanSnapshots(row.id, keep, row.removable);
                    return `Removed ${removed} ${removed === 1 ? 'checkpoint' : 'checkpoints'} from ${label}.`;
                  })}>Confirm removal</button>
                </> : <button type="button" disabled={disabled} className="secondary"
                  onClick={() => setReview(row.id)}>Review {count}</button>)}
              </div>;
            })}
            {visible.length === 0 && <div className="preference-row">No threads found.</div>}
            {visible.length > limit && <div className="preference-row"><button className="secondary" type="button"
              onClick={() => setLimit(n => n + PAGE_SIZE)}>Show more</button></div>}
          </div>
        </section>
      </>}
    </div>
  );
}
