import { save } from '@tauri-apps/plugin-dialog';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/clock';
import type { ThreadFileTask } from '../lib/threadFile';
import type { Project, ThreadFile } from '../lib/types';
import { Switch } from './ui/Fields';
import { OptionSelect } from './ui/OptionSelect';
import './ThreadFileDialog.css';

/** Takes a thread to another computer as a file, and opens one that came from there. */
export function ThreadFileDialog({ task, projects, activeProjectId, onClose, onSaved, onOpened }: {
  task: ThreadFileTask; projects: Project[]; activeProjectId: string | null; onClose: () => void;
  onSaved: (path: string) => void; onOpened: (id: string, warning: string | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState(true);
  const [file, setFile] = useState<ThreadFile>();
  const [project, setProject] = useState(activeProjectId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const path = task.kind === 'open' ? task.path : '';
  useEffect(() => {
    if (!path) return;
    let current = true;
    void api.readThreadFile(path).then(found => {
      if (!current) return;
      setFile(found);
      const same = projects.find(item => item.name.toLowerCase() === found.project?.toLowerCase());
      if (same) setProject(same.id);
    }, e => { if (current) setError(errorMessage(e)); });
    return () => { current = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the projects are only a first guess
  }, [path]);

  async function run() {
    setBusy(true); setError('');
    try {
      if (task.kind === 'save') {
        const name = task.title.replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 80) || 'Thread';
        const target = await save({ title: 'Save the thread', defaultPath: `${name}.lmthread`, filters: [{ name: 'LM Code thread', extensions: ['lmthread'] }] });
        if (!target) return;
        await api.saveThreadFile(task.id, target, code && task.project);
        onSaved(target);
      } else {
        const opened = await api.openThreadFile(path, project || null, code && !!project && !!file?.branch);
        onOpened(opened.id, opened.warning);
      }
      onClose();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const saving = task.kind === 'save';
  return <dialog ref={dialog} className="private-values thread-file" aria-labelledby="thread-file-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <form onSubmit={event => { event.preventDefault(); void run(); }}>
      <header><h2 id="thread-file-title">{saving ? 'Continue on another computer' : 'Open a thread from another computer'}</h2>
        <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button></header>
      {saving ? <>
        <p>Saves “{task.title}” to a file. Open the file in LM Code on the other computer and go on there. The thread stays here too.</p>
        {task.project && <label className="thread-file-row"><span>Take the code along<small>Commits that are not pushed and edits that are not committed. Files Git ignores, such as .env, stay here.</small></span>
          <Switch label="Take the code along" checked={code} disabled={busy} onChange={setCode} /></label>}
      </> : file && <>
        <div className="thread-file-card"><strong>{file.title || 'Untitled thread'}</strong>
          <small>{file.messages} {file.messages === 1 ? 'message' : 'messages'}{file.project && <> from {file.project}</>}{file.exportedAt > 0 && <> · saved {formatDateTime(file.exportedAt)}</>}</small></div>
        <div className="thread-file-row"><span>Project</span>
          <OptionSelect label="Project for this thread" value={project} disabled={busy} onChange={setProject}>
            <option value="">No project</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </OptionSelect></div>
        {file.branch && <label className="thread-file-row"><span>Bring its code<small>{project ? <>“{file.branch}”{file.edits && ' with uncommitted edits'}, in a worktree of its own. Your files stay as they are.</> : 'Choose a project first.'}</small></span>
          <Switch label="Bring its code" checked={code && !!project} disabled={busy || !project} onChange={setCode} /></label>}
      </>}
      {!saving && !file && !error && <p role="status">Reading the file…</p>}
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="primary" autoFocus disabled={busy || (!saving && !file)}>{saving ? busy ? 'Saving…' : 'Save file…' : busy ? 'Opening…' : 'Open thread'}</button></footer>
    </form>
  </dialog>;
}
