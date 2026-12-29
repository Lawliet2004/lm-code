import { FileText, X } from 'lucide-react';
import type { Attachment } from '../lib/attachments';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';
import { useSidebarRouter } from '../lib/sidebarContext';
import { isPdfPath } from '../lib/sidebarLinks';
import { FileTypeIcon } from './FileTypeIcon';

/** Files that go with a message being written or edited. */
export function AttachmentChips({ files, disabled = false, onPreviewImage, onRemove }: {
  files: Attachment[];
  disabled?: boolean;
  onPreviewImage?: (file: Attachment) => void;
  onRemove: (id: string) => void;
}) {
  const sidebar = useSidebarRouter();
  if (!files.length) return null;
  const open = (file: Attachment) => {
    const document = { title: file.name, path: file.name, bytes: file.size };
    if (file.mediaUrl?.startsWith('data:application/pdf') || isPdfPath(file.name)) {
      sidebar?.openDocument({ ...document, kind: 'pdf', mediaUrl: file.mediaUrl });
    } else {
      sidebar?.openDocument({ ...document, kind: 'document', content: file.content, language: languageFromPath(file.name) });
    }
  };
  return (
    <div className="attachment-list" aria-label="Attached files">
      {files.map(file => {
        const video = file.mediaUrl?.startsWith('data:video/');
        const size = `${Math.max(1, Math.ceil(file.size / 1024))} KB`;
        const edited = file.imageEdit && file.imageUrl !== file.imageEdit.originalImageUrl;
        const canOpen = Boolean(sidebar) && !video && !file.imageUrl;
        const kind = file.imageUrl ? 'Image' : video ? 'Video' : file.mediaUrl ? 'PDF' : (canOpen && languageFromPath(file.name)) || 'Text';
        const body = <>
          {file.imageUrl ? <img src={file.imageUrl} alt="" width={40} height={40} className="attachment-thumb" />
            : video ? <FileText size={18} /> : <FileTypeIcon path={file.name} size={20} />}
          <span>
            <strong>{file.name}</strong>
            <small>{size} · {kind}{edited && <span className="attachment-edited-note"> · Edited</span>}</small>
          </span>
        </>;
        const preview = file.imageUrl && onPreviewImage;
        const label = preview ? `Preview ${file.name}` : `Open ${file.name} in right sidebar`;
        return (
          <div className="attachment-chip" key={file.id}>
            {preview || canOpen
              ? <button type="button" className="attachment-preview-trigger" aria-label={label} title={label}
                  onClick={() => preview ? preview(file) : open(file)}>{body}</button>
              : body}
            <button type="button" className="icon-button" aria-label={`Remove ${file.name}`} disabled={disabled} onClick={() => onRemove(file.id)}>
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
