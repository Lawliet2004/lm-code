import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatBytes } from '../lib/formatBytes';
import { historyTitle } from '../lib/threadTitle';
import type { StorageReport } from '../lib/types';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { ConfirmButton } from './ui/ConfirmButton';
import { Select } from './ui/Select';
import './StorageSettings.css';

const STEP = 30;
const MIB = 1_048_576;
const PARTS = [{ key: 'messages', label: 'Messages' }, { key: 'artifacts', label: 'Tool output' }, { key: 'snapshots', label: 'File versions' }] as const;
const LIMITS = [64, 128, 256, 512, 1024].map(mib => ({ value: String(mib), label: mib < 1024 ? `${mib} MB` : '1 GB' }));
const VERSIONS = [1, 5, 10, 32, 64].map(keep => ({ value: String(keep), label: keep === 1 ? 'The newest one' : `The newest ${keep}` }));
type Row = StorageReport['conversations'][number];
const size = (row: Row) => row.messages + row.artifacts + row.snapshots;

export default function StorageSettings() {
  const [report, setReport] = useState<StorageReport>();
  /** A limit that was picked but not agreed to yet. */
  const [versions, setVersions] = useState<number>();
  const [output, setOutput] = useState<number>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(STEP);

  useEffect(() => {
    let current = true;
    setBusy(true); setError('');
    api.storageUsage(versions).then(next => { if (current) setReport(next); }, e => { if (current) setError(errorMessage(e)); }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [versions, revision]);

  async function apply(task: () => Promise<string>) {
    setBusy(true); setNotice('');
    try { setNotice(await task()); setRevision(value => value + 1); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  const locked = busy || !!error;
  const rows = useMemo(() => [...(report?.conversations ?? [])].sort((a, b) => size(b) - size(a)), [report]);
  const words = query.trim().toLowerCase();
  const shown = rows.filter(row => historyTitle(row.title).toLowerCase().includes(words));
  const keep = versions ?? report?.keep ?? 32;
  const over = output === undefined ? 0 : rows.filter(row => row.artifacts > output * MIB).length;
  const old = rows.reduce((sum, row) => sum + row.removable.length, 0);
  return <SettingsPage title="Storage" description="What your threads keep on this computer.">
    {error && <div className="error-banner storage-error" role="alert"><span>{error}</span><button type="button" className="secondary" disabled={busy} onClick={() => setRevision(value => value + 1)}>Try again</button></div>}
    {notice && <p className="catalog-notice" role="status">{notice}</p>}
    {!report && !error && <p className="settings-foot" role="status">Measuring…</p>}
    {report && <>
      <Total rows={rows} />
      <SettingsSection title="Limits">
        <SettingsRow title="Tool output per thread" description="Long results of commands and tools. The oldest go first. Messages and the newest result always stay."
          control={id => <Select id={id} label="Tool output per thread" value={String(output ?? report.artifactLimitMib)} options={LIMITS} disabled={locked} onChange={value => {
            const next = Number(value);
            if (next >= report.artifactLimitMib) { setOutput(undefined); if (next > report.artifactLimitMib) void apply(async () => { await api.saveArtifactRetention(next); return 'Saved.'; }); }
            else setOutput(next);
          }} />} />
        {output !== undefined && <Agree text={over ? `${over} ${over === 1 ? 'thread holds' : 'threads hold'} more than that. Their oldest output is deleted when they save something new.` : 'No thread holds more than that now.'} disabled={locked}
          onCancel={() => setOutput(undefined)} onAgree={() => void apply(async () => { await api.saveArtifactRetention(output); setOutput(undefined); return 'Saved.'; })} />}
        <SettingsRow title="File versions per thread" description="Kept from before each change, so you can go back. Files that did not change are stored once."
          control={id => <Select id={id} label="File versions per thread" value={String(keep)} options={VERSIONS} disabled={locked} onChange={value => { setNotice(''); setVersions(Number(value) === report.keep ? undefined : Number(value)); }} />} />
        {versions !== undefined && versions !== report.keep && <Agree disabled={locked} onCancel={() => setVersions(undefined)}
          text={old ? `${old} older ${old === 1 ? 'version goes' : 'versions go'} when their thread next changes a file. You can also remove them below right away.` : 'Nothing has to go for that.'}
          onAgree={() => void apply(async () => { await api.saveSnapshotRetention(versions); return 'Saved.'; })} />}
        {report.pending > 0 && <SettingsRow title="Files that could not be removed" description={`${report.pending} ${report.pending === 1 ? 'file was' : 'files were'} in use the last time.`}
          control={<button type="button" className="secondary" disabled={locked} onClick={() => void apply(async () => (await api.retrySnapshotCleanup() ? 'Some files are still in use. Try again later.' : 'All of them are gone.'))}>Try again</button>} />}
        <SettingsRow title="Search index" description="Makes searching messages fast. It is built again with the next search."
          control={<ConfirmButton label="Clear" confirm="Clear the index" disabled={locked} onConfirm={() => void apply(async () => { await api.clearSearchCache(); return 'The search index is cleared.'; })} />} />
      </SettingsSection>
      <SettingsSection title="Threads by size">
        {rows.length > 6 && <label className="storage-find"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Find a thread" placeholder="Find a thread" value={query} onChange={event => { setQuery(event.target.value); setLimit(STEP); }} /></label>}
        {shown.slice(0, limit).map(row => {
          const title = historyTitle(row.title.trim()) || 'Untitled thread', gone = row.removable.length;
          return <div key={row.id} className="preference-row storage-row" role="group" aria-label={title}>
            <div className="preference-copy"><span className="preference-title">{title}</span>
              <span className="preference-desc">{PARTS.filter(part => row[part.key] > 0).map(part => `${part.label} ${formatBytes(row[part.key])}`).join(' · ') || 'Empty'}</span></div>
            {gone > 0 && <ConfirmButton label={`Remove ${gone} old ${gone === 1 ? 'version' : 'versions'}`} confirm="Remove for good" disabled={locked} onConfirm={() => void apply(async () => {
              const removed = await api.cleanSnapshots(row.id, keep, row.removable);
              return `Removed ${removed} old ${removed === 1 ? 'version' : 'versions'} from ${title}.`;
            })} />}
            <strong>{formatBytes(size(row))}</strong>
          </div>;
        })}
        {!shown.length && <p className="settings-foot">{rows.length ? 'Nothing matches.' : 'No threads yet.'}</p>}
        {shown.length > limit && <button type="button" className="settings-more" onClick={() => setLimit(limit + STEP)}>Show more</button>}
      </SettingsSection>
    </>}
  </SettingsPage>;
}

/** Deleting something later still needs a yes now. */
function Agree({ text, disabled, onAgree, onCancel }: { text: string; disabled: boolean; onAgree: () => void; onCancel: () => void }) {
  return <div className="storage-agree" role="group" aria-label="Confirm the new limit"><span>{text}</span>
    <button type="button" className="secondary" onClick={onCancel}>Cancel</button><button type="button" className="primary" disabled={disabled} onClick={onAgree}>Use this limit</button></div>;
}

/** One bar for the whole, split by what takes the space. */
function Total({ rows }: { rows: Row[] }) {
  const parts = PARTS.map(part => ({ ...part, bytes: rows.reduce((sum, row) => sum + row[part.key], 0) }));
  const total = parts.reduce((sum, part) => sum + part.bytes, 0);
  return <section className="storage-total" aria-label="Total">
    <p><strong>{formatBytes(total)}</strong> in {rows.length} {rows.length === 1 ? 'thread' : 'threads'}</p>
    {total > 0 && <div className="storage-bar" aria-hidden="true">{parts.map((part, index) => part.bytes > 0 && <span key={part.key} data-part={index} title={`${part.label}: ${formatBytes(part.bytes)}`} style={{ flexGrow: part.bytes }} />)}</div>}
    <ul>{parts.map((part, index) => <li key={part.key}><i data-part={index} aria-hidden="true" />{part.label} <b>{formatBytes(part.bytes)}</b></li>)}</ul>
  </section>;
}
