import { useEffect, useRef, useState } from 'react';
import { LONGEST_PROMPT, projectOf, readPromptLink } from '../lib/promptLink';
import type { Project } from '../lib/types';
import './PromptLink.css';

/** Shows what a link brought before any of it reaches the composer. */
export function PromptLink({ address, busy, projects, onUse, onClose }: {
  address: string; busy?: boolean; projects: readonly Project[]; onUse: (prompt: string, projectId: string | null) => void; onClose: () => void;
}) {
  const link = readPromptLink(address);
  const wanted = link?.repository;
  const [project, setProject] = useState<Project | null | undefined>(wanted ? undefined : null);
  const dialog = useRef<HTMLDialogElement>(null);
  const known = useRef(projects);
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    void projectOf(wanted, known.current).then(found => { if (active) setProject(found ?? null); });
    return () => { active = false; };
  }, [wanted]);
  return <dialog ref={dialog} className="prompt-link" aria-labelledby="prompt-link-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id="prompt-link-title">{link ? 'Use the prompt from this link?' : 'This link cannot be used'}</h2>
    {link ? <>
      <p>It goes into the message box of a new thread{project ? <> in <strong>{project.name}</strong></> : ''}. Nothing is sent until you send it.</p>
      <pre tabIndex={0} aria-label="Prompt">{link.prompt}</pre>
      {wanted && project === null && <p className="prompt-link-note">It was written for <code>{wanted}</code>, which is not one of your projects.</p>}
      {link.hidden && <p className="prompt-link-note" role="alert">Invisible characters were taken out. Be careful with links that hide something.</p>}
      {link.cut && <p className="prompt-link-note">Only the first {LONGEST_PROMPT.toLocaleString()} characters were kept.</p>}
    </> : <p>It has no prompt, or it was made for something else.</p>}
    <div className="prompt-link-actions">
      <button type="button" className="secondary" autoFocus onClick={onClose}>{link ? 'Cancel' : 'Close'}</button>
      {link && <button type="button" className="primary" disabled={busy || project === undefined} onClick={() => onUse(link.prompt, project?.id ?? null)}>Use in a new thread</button>}
    </div>
  </dialog>;
}
