import { History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { formatRelativeTime } from '../lib/relativeTime';
import type { SnapshotView, StagedRevertView } from '../lib/types';
import { SettingsEmpty, SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';

const count = (amount: number) => `${amount} ${amount === 1 ? 'file' : 'files'}`;
const SHOWN = 20;

/** The versions of files LM Code kept before the open thread changed them. */
export function SnapshotsSettings({ conversationId, conversationTitle }: { conversationId: string | null; conversationTitle?: string }) {
  const [snapshots, setSnapshots] = useState<SnapshotView[]>();
  const [staged, setStaged] = useState<StagedRevertView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(SHOWN);

  useEffect(() => {
    setSnapshots(undefined); setStaged(null); setError(''); setNotice(''); setLimit(SHOWN);
    if (!nativeAvailable || !conversationId) return;
    let current = true;
    void Promise.all([api.listSnapshots(conversationId), api.getStagedRevert?.(conversationId).catch(() => null) ?? null]).then(([list, pending]) => {
      if (current) { setSnapshots(list); setStaged(pending); }
    }, e => { if (current) { setSnapshots([]); setError(errorMessage(e)); } });
    return () => { current = false; };
  }, [conversationId]);

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await task(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const apply = (revert: StagedRevertView) => run(async () => {
    const { restored, deleted, failed } = await api.commitRevert(revert.id);
    setStaged(null);
    setNotice([`${count(restored.length)} restored`, deleted.length && `${count(deleted.length)} removed again`, failed.length && `${count(failed.length)} could not be changed`].filter(Boolean).join(', ') + '.');
  });
  const page = (children: React.ReactNode) => <SettingsPage title="Snapshots" description="Before a thread changes a file, LM Code keeps the version from before. You can go back to it here.">{children}</SettingsPage>;
  if (!nativeAvailable) return page(<SettingsEmpty icon={<History size={20} />} title="Snapshots need the desktop app" />);
  if (!conversationId) return page(<SettingsEmpty icon={<History size={20} />} title="No thread is open">Open a thread to see the versions it kept.</SettingsEmpty>);
  return page(<>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p className="catalog-notice" role="status">{notice}</p>}
    {staged && <SettingsSection title="Go back to this version?">
      <SettingsRow title={count(staged.paths.length)} description={<span className="settings-path">{staged.paths.join(', ') || 'No file changes were recorded.'}</span>}
        control={<><button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { await api.discardRevert(staged.id); setStaged(null); })}>Keep the files</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void apply(staged)}>{busy ? 'Restoring…' : 'Restore'}</button></>} />
    </SettingsSection>}
    <SettingsSection title={conversationTitle || 'This thread'}>
      {!snapshots ? <p className="settings-foot" role="status">Reading…</p> : !snapshots.length ? <SettingsEmpty icon={<History size={20} />} title="No versions yet">They appear here once this thread changes a file.</SettingsEmpty>
        : snapshots.slice(0, limit).map(item => <SettingsRow key={item.id} title={formatRelativeTime(item.createdAt * 1000) || 'Earlier'} note={count(item.files.length)}
          description={<span className="settings-path" title={item.files.map(file => file.path).join('\n')}>{item.files.slice(0, 3).map(file => file.path).join(', ')}{item.files.length > 3 ? ` and ${item.files.length - 3} more` : ''}{item.skipped.length > 0 ? ` · ${item.skipped.length} too large to keep` : ''}</span>}
          control={<button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { setStaged(await api.stageRevert(conversationId, item.id)); })}>Go back…</button>} />)}
      {snapshots && snapshots.length > limit && <button type="button" className="settings-more" onClick={() => setLimit(limit + SHOWN)}>Show more</button>}
    </SettingsSection>
  </>);
}
