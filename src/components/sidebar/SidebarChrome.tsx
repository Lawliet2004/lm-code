import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, Download, ExternalLink, RotateCw } from 'lucide-react';
import { FileTypeIcon } from '../FileTypeIcon';

export function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function useBase64BlobUrl(base64: string | undefined, mimeType: string | undefined): { url: string | null; error: string } {
  const result = useMemo<{ url: string | null; error: string }>(() => {
    if (!base64 || !mimeType) return { url: null, error: '' };
    if (typeof URL.createObjectURL !== 'function') return { url: null, error: '' };
    try {
      const bytes = decodeBase64ToBytes(base64);
      return { url: URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: mimeType })), error: '' };
    } catch {
      return { url: null, error: 'Could not decode file contents for inline preview.' };
    }
  }, [base64, mimeType]);

  useEffect(() => {
    if (!result.url) return;
    const url = result.url;
    return () => { URL.revokeObjectURL?.(url); };
  }, [result.url]);

  return result;
}

export function SidebarViewerHeader({
  title,
  iconPath,
  fullPath,
  meta,
  children,
  copyLabel,
  copied,
  onCopy,
  onSave,
  saveLabel,
  downloadHref,
  downloadName,
  onOpenExternal,
  onReload,
  reloading,
}: {
  title: string;
  iconPath: string;
  fullPath?: string;
  meta?: string;
  children?: ReactNode;
  copyLabel?: string;
  copied?: boolean;
  onCopy?: () => void;
  onSave?: () => void;
  saveLabel?: string;
  downloadHref?: string;
  downloadName?: string;
  onOpenExternal?: () => void;
  onReload?: () => void;
  reloading?: boolean;
}) {
  return (
    <div className="file-bar sidebar-doc-bar">
      <span className="file-breadcrumb" title={fullPath ?? title}>
        <span className="file-breadcrumb-leaf">
          <FileTypeIcon path={iconPath} size={14} />
          <span>{title}</span>
        </span>
        {meta && <small className="sidebar-doc-meta">{meta}</small>}
      </span>
      <div className="file-bar-actions">
        {children}
        {onCopy && (
          <button
            type="button"
            className="icon-button"
            aria-label={copyLabel ?? `Copy ${title}`}
            title={copyLabel ?? 'Copy'}
            onClick={onCopy}
          >
            {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
          </button>
        )}
        {onSave && (
          <button
            type="button"
            className="icon-button"
            aria-label={saveLabel ?? `Save ${title}`}
            title="Save copy"
            onClick={onSave}
          >
            <Download size={14} />
          </button>
        )}
        {!onSave && downloadHref && (
          <a
            className="icon-button"
            aria-label={saveLabel ?? `Download ${title}`}
            title="Download"
            download={downloadName ?? title}
            href={downloadHref}
          >
            <Download size={14} />
          </a>
        )}
        {onOpenExternal && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Open ${title} externally`}
            title="Open in external application"
            onClick={onOpenExternal}
          >
            <ExternalLink size={14} />
          </button>
        )}
        {onReload && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Reload ${title}`}
            title="Reload"
            disabled={reloading}
            onClick={onReload}
          >
            <RotateCw size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

export function SidebarNotice({ error, notice, onRetry, retrying }: {
  error?: string;
  notice?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { setDismissed(false); }, [error, notice]);
  return (
    <>
      {error && !dismissed && (
        <div className="editor-error" role="alert">
          <span>{error}</span>
          {onRetry && <button type="button" onClick={onRetry} disabled={retrying}>Retry</button>}
          <button type="button" onClick={() => setDismissed(true)}>Dismiss</button>
        </div>
      )}
      {notice && <p className="sidebar-doc-notice" role="status">{notice}</p>}
    </>
  );
}
