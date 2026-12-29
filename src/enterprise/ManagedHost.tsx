import { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { errorMessage } from '../lib/api';
import type { Page } from '../components/Sidebar';
import { refreshEnterprise, useManaged } from './status';
import { Modal } from './ui';
import { native } from './native';

interface Question { id: string; title: string; message: string }

/** Questions and messages from the backend. Closing a question means no. */
export default function ManagedHost({ onOpen }: { onOpen: (page: Page) => void }) {
  const managed = useManaged();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [notice, setNotice] = useState('');
  const [hidden, setHidden] = useState('');
  useEffect(() => {
    let stopped = false;
    const stops: (() => void)[] = [];
    const add = (listening: Promise<() => void>) => void listening.then(stop => { if (stopped) stop(); else stops.push(stop); }, () => {});
    add(native.on<Question>('enterprise-prompt', item => setQuestions(old => [...old.filter(other => other.id !== item.id), item])));
    add(native.on<{ id: string }>('enterprise-prompt-closed', item => setQuestions(old => old.filter(other => other.id !== item.id))));
    add(native.on<{ message: string }>('enterprise-notice', item => setNotice(item.message)));
    add(native.on('enterprise-changed', () => void refreshEnterprise()));
    // Dates such as the last contact move without an event.
    const timer = window.setInterval(() => { if (!document.hidden) void refreshEnterprise(); }, 60_000);
    return () => { stopped = true; window.clearInterval(timer); stops.forEach(stop => stop()); };
  }, []);
  const question = questions[0];
  const answer = (allow: boolean) => {
    native.answer(question.id, allow).then(
      () => setQuestions(old => old.filter(item => item.id !== question.id)),
      // The question already ended, for example because the request stopped.
      e => { setQuestions(old => old.filter(item => item.id !== question.id)); setNotice(errorMessage(e)); },
    );
  };
  const problem = managed && (managed.condition.state !== 'current' ? managed.condition.message ?? `${managed.organization.name} removed this device. AI use is blocked.` : managed.warning ?? '');
  return (
    <>
      {problem && hidden !== problem && (
        <div className="ent-notice" role="alert"><Lock size={15} aria-hidden /><span>{problem}</span>
          <button type="button" className="secondary" onClick={() => onOpen('org-sync')}>Details</button>
          <button type="button" className="icon-button" aria-label="Hide this message" onClick={() => setHidden(problem)}><X size={15} /></button></div>
      )}
      {!problem && notice && (
        <div className="ent-notice" role="status"><Lock size={15} aria-hidden /><span>{notice}</span>
          {managed?.blockedRequest && <button type="button" className="secondary" onClick={() => { setNotice(''); onOpen('org-security'); }}>Ask for approval</button>}
          <button type="button" className="icon-button" aria-label="Dismiss message" onClick={() => setNotice('')}><X size={15} /></button></div>
      )}
      {question && (
        <Modal key={question.id} title={question.title} onClose={() => answer(false)}>
          <p className="ent-note ent-question">{question.message}</p>
          <div className="ent-modal-actions">
            <button type="button" className="secondary" autoFocus onClick={() => answer(false)}>Cancel</button>
            <button type="button" className="primary" onClick={() => answer(true)}>Continue</button>
          </div>
        </Modal>
      )}
    </>
  );
}
