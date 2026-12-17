import { useEffect, useMemo, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import type { ChangedFile } from '../lib/toolActivity';
import type { SnapshotView } from '../lib/types';

// A snapshot restores every path it contains. Only offer it for a complete,
// continuous chain of edits with an exact preimage for every affected path.
function versions(changes: ChangedFile[]) {
  const files = new Map<string, { before?: string; after: string }>();
  for (const change of changes) {
    if (change.destination || !change.sha256 || !/^[a-f0-9]{64}$/.test(change.sha256)) return;
    const previous = files.get(change.path);
    if (previous && previous.after !== change.beforeSha256) return;
    if (!previous && !change.beforeSha256 && change.kind !== 'create') return;
    files.set(change.path, { before: previous ? previous.before : change.beforeSha256, after: change.sha256 });
  }
  return files.size ? files : undefined;
}

export function UndoEdits({ root, conversationId, changes }: {
  root: string; conversationId: string; changes: ChangedFile[];
}) {
  const files = useMemo(() => versions(changes), [changes]);
  const [match, setMatch] = useState<SnapshotView>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setMatch(undefined);
    setConfirming(false);
    setNotice('');
    if (!files) return;
    let disposed = false;
    api.listSnapshots(conversationId).then(snapshots => {
      if (disposed) return;
      setMatch(snapshots.find(snapshot => snapshot.conversationId === conversationId && !snapshot.skipped.length &&
        snapshot.files.length === files.size && snapshot.files.every(file => {
          const version = files.get(file.path);
          return version && (file.deleted ? version.before === undefined : file.sha256 === version.before);
        })));
    }).catch(() => { /* Snapshot support is optional. */ });
    return () => { disposed = true; };
  }, [conversationId, root, files]);

  async function restore() {
    if (!match || !files || busy) return;
    setBusy(true);
    setNotice('');
    try {
      if (await api.getStagedRevert(conversationId)) throw new Error('Finish the pending revert in Thread details first.');
      const staged = await api.stageRevert(conversationId, match.id);
      try {
        if (staged.conversationId !== conversationId || staged.snapshotId !== match.id ||
          staged.paths.length !== files.size || !staged.paths.every(path => files.has(path))) {
          throw new Error('The saved file list has changed. Nothing was undone.');
        }
        // The native commit also rejects changes made after staging.
        for (const [path, version] of files) {
          const current = await api.editorRead(root, path);
          if (current.sha256 !== version.after) throw new Error(`${path} has changed since this response. Nothing was undone.`);
        }
      } catch (error) {
        await api.discardRevert(staged.id);
        throw error;
      }
      const report = await api.commitRevert(staged.id);
      setMatch(undefined);
      setNotice(report.failed.length ? `Could not restore ${report.failed.length} files. Review the pending revert in Thread details.` : 'Edits undone.');
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }
  return <>
    {match && <button type="button" className="file-undo" aria-expanded={confirming} disabled={busy}
      onClick={() => { setNotice(''); setConfirming(!confirming); }}>Undo <Undo2 size={15} aria-hidden="true" /></button>}
    {confirming && match && <div className="file-undo-panel">
      <div className="file-undo-targets">
        Undo these changes?
        <ul>{match.files.map(file => <li key={file.path}>{file.deleted ? 'Remove' : 'Restore'} <code>{file.path}</code></li>)}</ul>
      </div>
      <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void restore()}>{busy ? 'Checking files…' : 'Confirm undo'}</button>
    </div>}
    {notice && <div className="file-undo-panel" role="status">{notice}</div>}
  </>;
}
