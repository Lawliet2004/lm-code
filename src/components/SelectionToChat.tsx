import { useEffect, useState } from 'react';
import { Quote } from 'lucide-react';
import type { AttachContext } from '../lib/quotes';

/** Only read the selected bytes on explicit user action, never while dragging. */
export function SelectionToChat({ onAttach, read, label }: {
  onAttach: AttachContext;
  read: () => string;
  label: string;
}) {
  const [feedback, setFeedback] = useState<{ error?: string }>();
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), feedback.error ? 5000 : 2200);
    return () => clearTimeout(timer);
  }, [feedback]);
  return <div className="selection-to-chat">
    {feedback && <span role={feedback.error ? 'alert' : 'status'}>{feedback.error || 'Added to chat draft'}</span>}
    <button type="button" aria-label={label} onMouseDown={event => event.preventDefault()} onClick={() => {
      const text = read();
      setFeedback({ error: text ? onAttach(text) : 'Select some text first.' });
    }}>
      <Quote size={14} aria-hidden="true" /> Add to chat
    </button>
  </div>;
}
