import { useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FileText, RotateCw } from 'lucide-react';
import { api, errorMessage, nativeAvailable, type PdfTextResult } from '../lib/api';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { FileTypeIcon } from './FileTypeIcon';

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 5
    && bytes[0] === 0x25 // %
    && bytes[1] === 0x50 // P
    && bytes[2] === 0x44 // D
    && bytes[3] === 0x46 // F
    && bytes[4] === 0x2d; // -
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const TEXT_PAGE_BATCH = 4;

export function PdfSidebarViewer({
  title,
  mediaUrl,
  root,
  path,
  bytes,
  active,
}: {
  title: string;
  mediaUrl?: string;
  root?: string;
  path?: string;
  bytes?: number;
  active: boolean;
}) {
  const isWorkspacePdf = Boolean(root && path);
  const [mode, setMode] = useState<'pdf' | 'text'>('pdf');
  const [reloadSeq, setReloadSeq] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dataUrl, setDataUrl] = useState<string | null>(mediaUrl ?? null);
  const [sizeBytes, setSizeBytes] = useState<number | undefined>(bytes);
  const [totalPages, setTotalPages] = useState<number | undefined>(undefined);
  const [encrypted, setEncrypted] = useState<boolean>(false);
  const [pageStart, setPageStart] = useState(1);
  const [textResult, setTextResult] = useState<PdfTextResult | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState('');
  const { copied, copyText } = useCopyFeedback();

  useEffect(() => {
    if (isWorkspacePdf) return;
    setDataUrl(mediaUrl ?? null);
    setSizeBytes(bytes);
    setError('');
  }, [isWorkspacePdf, mediaUrl, bytes]);

  useEffect(() => {
    if (!isWorkspacePdf || !root || !path) return;
    if (!nativeAvailable) {
      setError('Open the desktop application to preview local workspace PDF files.');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setNotice('');
    setDataUrl(null);
    setTextResult(null);
    setTextError('');
    api.editorReadMedia(root, path)
      .then(doc => {
        if (cancelled) return;
        if (doc.mimeType !== 'application/pdf') {
          setError('This file is not a valid PDF document.');
          return;
        }
        setDataUrl(`data:application/pdf;base64,${doc.base64}`);
        setSizeBytes(doc.sizeBytes);
        setTotalPages(doc.totalPages);
        setEncrypted(Boolean(doc.encrypted));
      })
      .catch(e => { if (!cancelled) setError(errorMessage(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [isWorkspacePdf, root, path, reloadSeq]);

  useEffect(() => {
    if (mode !== 'text' || !isWorkspacePdf || !root || !path || !nativeAvailable) return;
    let cancelled = false;
    setTextLoading(true);
    setTextError('');
    api.editorReadPdfText(root, path, pageStart, TEXT_PAGE_BATCH)
      .then(res => {
        if (cancelled) return;
        setTextResult(res);
        setTotalPages(res.totalPages);
      })
      .catch(e => { if (!cancelled) setTextError(errorMessage(e)); })
      .finally(() => { if (!cancelled) setTextLoading(false); });
    return () => { cancelled = true; };
  }, [mode, isWorkspacePdf, root, path, pageStart, reloadSeq]);

  const blobResult = useMemo<{ url: string | null; error: string }>(() => {
    if (!dataUrl) return { url: null, error: '' };
    const prefix = 'data:application/pdf;base64,';
    if (!dataUrl.startsWith(prefix)) {
      return { url: null, error: 'Invalid PDF data.' };
    }
    try {
      const decoded = decodeBase64(dataUrl.slice(prefix.length));
      if (!hasPdfHeader(decoded)) {
        return { url: null, error: 'This file does not contain a valid PDF header.' };
      }
      if (typeof URL.createObjectURL !== 'function') {
        return { url: null, error: '' };
      }
      return { url: URL.createObjectURL(new Blob([decoded.buffer as ArrayBuffer], { type: 'application/pdf' })), error: '' };
    } catch {
      return { url: null, error: 'Could not decode this PDF file.' };
    }
  }, [dataUrl]);

  useEffect(() => {
    if (!blobResult.url) return;
    const url = blobResult.url;
    return () => { URL.revokeObjectURL?.(url); };
  }, [blobResult.url]);

  const extractedText = useMemo(
    () => (textResult?.pages ?? [])
      .map(p => p.error ? `[Page ${p.page}]\n${p.error}` : `[Page ${p.page}]\n${p.text ?? ''}`)
      .join('\n\n'),
    [textResult],
  );

  const fileName = (path ?? title).split(/[\\/]/).pop() || title;
  const metaParts = [
    totalPages !== undefined ? `${totalPages} ${totalPages === 1 ? 'page' : 'pages'}` : '',
    formatBytes(sizeBytes),
    encrypted ? 'Encrypted' : '',
  ].filter(Boolean);

  async function saveCopy() {
    if (!dataUrl) return;
    try {
      const dest = await save({
        title: 'Save PDF copy',
        defaultPath: fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!dest) return;
      await api.saveArtifactCopy(dest, dataUrl, 'application/pdf');
      setNotice(`Saved ${dest}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <section className="sidebar-doc-view sidebar-pdf-view" hidden={!active} aria-label={`PDF ${title}`}>
      <div className="file-bar sidebar-doc-bar">
        <span className="file-breadcrumb" title={path && root ? `${root}/${path}` : title}>
          <span className="file-breadcrumb-leaf">
            <FileTypeIcon path={path ?? `${title}.pdf`} size={14} />
            <span>{title}</span>
          </span>
          {metaParts.length > 0 && <small className="sidebar-doc-meta">{metaParts.join(' · ')}</small>}
        </span>
        <div className="file-bar-actions">
          {isWorkspacePdf && (
            <div className="sidebar-mode-toggle" role="group" aria-label="PDF view mode">
              <button type="button" className={mode === 'pdf' ? 'active' : ''} aria-pressed={mode === 'pdf'} onClick={() => setMode('pdf')}>PDF</button>
              <button type="button" className={mode === 'text' ? 'active' : ''} aria-pressed={mode === 'text'} onClick={() => setMode('text')}>Text</button>
            </div>
          )}
          {mode === 'text' && extractedText && (
            <button type="button" className="icon-button" aria-label="Copy extracted text" title="Copy extracted text" onClick={() => void copyText('pdf-text', extractedText)}>
              {copied === 'pdf-text' ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            </button>
          )}
          {dataUrl && (nativeAvailable ? (
            <button type="button" className="icon-button" aria-label="Save PDF copy" title="Save copy" onClick={() => void saveCopy()}>
              <Download size={14} />
            </button>
          ) : (
            <a className="icon-button" aria-label="Download PDF" title="Download PDF" download={fileName} href={blobResult.url || dataUrl}>
              <Download size={14} />
            </a>
          ))}
          {isWorkspacePdf && root && path && nativeAvailable && (
            <>
              <button type="button" className="icon-button" aria-label="Open PDF in external viewer" title="Open externally" onClick={() => void api.openWorkspacePath(`${root}/${path}`, root).catch(e => setError(errorMessage(e)))}>
                <ExternalLink size={14} />
              </button>
              <button type="button" className="icon-button" aria-label="Reload PDF" title="Reload" disabled={loading} onClick={() => { setPageStart(1); setReloadSeq(n => n + 1); }}>
                <RotateCw size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {(error || blobResult.error) && (
        <div className="editor-error" role="alert">
          <span>{error || blobResult.error}</span>
          {isWorkspacePdf && (
            <button type="button" onClick={() => setReloadSeq(n => n + 1)} disabled={loading}>Retry</button>
          )}
        </div>
      )}
      {notice && <p className="sidebar-doc-notice" role="status">{notice}</p>}

      {loading && <p className="tree-loading" role="status">Opening PDF…</p>}

      {!loading && mode === 'pdf' && blobResult.url && (
        <div className="sidebar-pdf-stage">
          <iframe className="sidebar-pdf-frame" src={blobResult.url} title={title} />
        </div>
      )}

      {!loading && mode === 'pdf' && !blobResult.url && !error && !blobResult.error && dataUrl && (
        <div className="sidebar-doc-empty">
          <FileText size={28} />
          <p>Inline PDF preview is unavailable in this environment.</p>
          <div className="editor-empty-actions">
            {isWorkspacePdf && (
              <button type="button" className="file-open" onClick={() => setMode('text')}>View extracted text</button>
            )}
            {isWorkspacePdf && root && path && nativeAvailable && (
              <button type="button" className="secondary" onClick={() => void api.openWorkspacePath(`${root}/${path}`, root).catch(e => setError(errorMessage(e)))}>Open externally</button>
            )}
          </div>
        </div>
      )}

      {mode === 'text' && isWorkspacePdf && (
        <div className="sidebar-pdf-text-pane">
          <div className="sidebar-pdf-pager">
            <button
              type="button"
              className="icon-button"
              aria-label="Previous PDF pages"
              disabled={textLoading || pageStart <= 1}
              onClick={() => setPageStart(p => Math.max(1, p - TEXT_PAGE_BATCH))}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {textResult
                ? `Pages ${textResult.returnedPages[0]}–${textResult.returnedPages[1]} of ${textResult.totalPages}`
                : `Page ${pageStart}`}
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label="Next PDF pages"
              disabled={textLoading || !textResult || textResult.returnedPages[1] >= textResult.totalPages}
              onClick={() => setPageStart(p => p + TEXT_PAGE_BATCH)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
          {textLoading && <p className="tree-loading" role="status">Extracting text…</p>}
          {textError && <div className="editor-error" role="alert">{textError}</div>}
          {!textLoading && !textError && textResult && (
            <div className="sidebar-pdf-pages">
              {textResult.pages.map(page => (
                <article key={page.page} className="sidebar-pdf-page-card">
                  <header>
                    <strong>Page {page.page}</strong>
                    {typeof page.chars === 'number' && <small>{page.chars.toLocaleString()} chars</small>}
                  </header>
                  {page.error ? (
                    <p className="editor-error" role="alert">{page.error}</p>
                  ) : page.text?.trim() ? (
                    <pre>{page.text}</pre>
                  ) : (
                    <p className="muted">No extractable text layer on this page (may be scanned).</p>
                  )}
                </article>
              ))}
              {textResult.truncated && (
                <p className="sidebar-doc-meta">Output truncated for this batch. Advance to view remaining pages.</p>
              )}
            </div>
          )}
        </div>
      )}

      {!loading && (
        <footer className="editor-status">
          <span>{mode === 'text' ? 'Text layer only · no OCR' : 'PDF preview'}</span>
          <span>
            {isWorkspacePdf
              ? mode === 'pdf'
                ? 'Switch to Text if preview is blank'
                : `${totalPages ?? '?'} pages`
              : formatBytes(sizeBytes)}
          </span>
        </footer>
      )}
    </section>
  );
}
