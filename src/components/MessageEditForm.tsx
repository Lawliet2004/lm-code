import { useMemo, useState } from 'react';
import { composeMessage, draftFromMessage } from '../lib/attachments';
import { AttachmentChips } from './AttachmentChips';

/** Edits a sent message, with the files it was sent with, and sends it again. */
export function MessageEditForm({ content, onSend, onClose }: {
  content: string;
  onSend: (content: string) => void;
  onClose: () => void;
}) {
  const original = useMemo(() => draftFromMessage(content), [content]);
  const [text, setText] = useState(original.text);
  const [files, setFiles] = useState(original.attachments);
  const [error, setError] = useState('');
  const empty = !text.trim() && !files.length;
  function submit() {
    if (empty) return;
    let message: string;
    // Sending without the files would change the request without saying so.
    try { message = composeMessage(text.trim(), files); }
    catch (e) { setError((e as Error).message); return; }
    onClose();
    onSend(message);
  }
  return (
    <form className="message-edit-form" onSubmit={event => { event.preventDefault(); submit(); }}>
      <textarea
        autoFocus
        aria-label="Edit message"
        rows={3}
        value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <AttachmentChips files={files} onRemove={id => { setError(''); setFiles(current => current.filter(file => file.id !== id)); }} />
      {error && <p className="attachment-error" role="alert">{error}</p>}
      <div className="message-edit-actions">
        <button type="submit" className="primary" disabled={empty}>Send edited</button>
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
