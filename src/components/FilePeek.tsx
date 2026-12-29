import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { CodeEditor } from './CodeEditor';

export interface PeekRequest { path: string; root: string; line?: number; seq: number }
const noop = () => {};

export function FilePeek({ file, onClose, onOpen }: {
  file: PeekRequest; onClose: () => void; onOpen: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    if (typeof element.showModal === 'function') element.showModal();
    else element.open = true;
    let live = true;
    api.editorRead(file.root, file.path).then(doc => {
      if (live) setText(doc.content);
    }).catch(e => { if (live) setError(errorMessage(e)); });
    return () => {
      live = false;
      element.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [file]);
  return createPortal(<dialog ref={dialog} className="file-peek" aria-label="File preview"
    onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } }}>
    <header className="review-tools">
      <strong title={file.path}>{file.path}{file.line ? ':' + file.line : ''}</strong>
      <button className="secondary" onClick={onOpen}>Open in editor</button>
      <button className="icon-button" aria-label="Close preview" onClick={onClose}><X size={16}/></button>
    </header>
    {error ? <p className="panel-empty" role="alert">{error}</p> : text === undefined
      ? <p className="panel-empty" role="status">Loading file…</p>
      : <CodeEditor readOnly path={file.path} initialContent={text} focusLine={file.line ? { line: file.line, seq: file.seq } : null}
        onChange={noop} onSave={noop} onCursor={noop} />}
  </dialog>, document.body);
}
