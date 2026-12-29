import { useState } from 'react';
import { X } from 'lucide-react';
import { formatMentionPath, type FileMentionRef } from '../lib/mentions';
import { quotePreviewText, type QuotedSelection } from '../lib/quotes';
import { FileTypeIcon } from './FileTypeIcon';
import { ReviewCommentForm } from './ReviewCommentForm';

/** Excerpts and review comments that go out with the draft. */
export function ComposerQuotes({ quotes, onRemove, onComment, onEditEnd }: {
  quotes: QuotedSelection[];
  onRemove: (id: string) => void;
  onComment: (id: string, comment: string) => void;
  onEditEnd: () => void;
}) {
  const [editing, setEditing] = useState<string>();
  if (!quotes.length) return null;
  return (
    <div className="composer-quotes" aria-label="Quoted excerpts">
      {quotes.map(quote => (
        quote.comment && editing === quote.id ? (
          <ReviewCommentForm key={quote.id} source={quote.text} initial={quote.comment}
            onCancel={() => { setEditing(undefined); onEditEnd(); }}
              onSave={comment => { onComment(quote.id, comment); setEditing(undefined); onEditEnd(); }} />
        ) : <div className="composer-quote-chip" key={quote.id} title={quote.text}>
          <span className="composer-quote-mark" aria-hidden="true">“</span>
          {quote.comment ? <button type="button" className="composer-quote-text review-chip"
            aria-label={`Edit comment on ${quote.text.split('\n')[0]}`}
            title={`${quote.text}\n${quote.comment}`} onClick={() => setEditing(quote.id)}>
            {quotePreviewText(quote.text.split('\n')[0], 40)} · {quotePreviewText(quote.comment)}
          </button> : <span className="composer-quote-text">{quotePreviewText(quote.text)}</span>}
          <button
            type="button"
            className="icon-button composer-quote-remove"
            aria-label="Remove quote"
            title="Remove quote"
            onClick={() => onRemove(quote.id)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Files named with @ in the draft. */
export function ComposerMentions({ files, onOpenFile, onRemove }: {
  files: FileMentionRef[];
  onOpenFile?: (path: string, line?: number) => void;
  onRemove: (raw: string) => void;
}) {
  if (!files.length) return null;
  return (
    <div className="composer-quotes composer-mentions" aria-label="Prioritized files">
      {files.map(file => {
        const { name } = formatMentionPath(file.path);
        const display = file.lineSpec ? `${name}:${file.lineSpec}` : name;
        const parsedLine = file.lineSpec ? Number.parseInt(file.lineSpec, 10) : undefined;
        return (
          <div className="composer-quote-chip composer-mention-chip" key={file.raw} title={`Prioritized file: ${file.path}${file.lineSpec ? `:${file.lineSpec}` : ''}`}>
            <FileTypeIcon path={file.path} size={13} />
            {onOpenFile ? (
              <button
                type="button"
                className="composer-mention-link"
                onClick={() => onOpenFile(file.path, Number.isFinite(parsedLine) ? parsedLine : undefined)}
              >
                {display}
              </button>
            ) : (
              <span className="composer-quote-text">{display}</span>
            )}
            <button
              type="button"
              className="icon-button composer-quote-remove"
              aria-label={`Remove ${file.path}`}
              title={`Remove @${file.raw}`}
              onClick={() => onRemove(file.raw)}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
