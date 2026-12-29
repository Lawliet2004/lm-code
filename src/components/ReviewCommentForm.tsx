import { useState } from 'react';
import './ReviewCommentForm.css';

export function ReviewCommentForm({ source, initial = '', changed, onSave, onCancel }: {
  source: string;
  initial?: string;
  changed?: boolean;
  onSave: (comment: string) => string | void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState('');
  const location = source.split('\n', 1)[0];
  function save() {
    if (!value.trim()) return;
    const issue = onSave(value.trim());
    if (issue) setError(issue);
  }
  // This also appears inside the main composer form when editing a comment.
  return <div className="review-note" role="group" aria-label={`Comment on ${location}`} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      save();
    }
  }}>
    <code title={source}>{location}</code>
    {changed && <span role="status">The diff changed. This comment quotes the original line.</span>}
    <textarea autoFocus aria-label="Review comment" rows={2} maxLength={4000} value={value}
      placeholder="What should change?" onChange={event => { setValue(event.target.value); setError(''); }} />
    {error && <span role="alert">{error}</span>}
    <div>
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="button" className="primary" onClick={save} disabled={!value.trim()}>
        {initial ? 'Save comment' : 'Add to chat'}
      </button>
    </div>
  </div>;
}
