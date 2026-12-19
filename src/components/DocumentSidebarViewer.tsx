import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Check, ChevronLeft, ChevronRight, Copy, Download, FileCode } from 'lucide-react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { languageFromPath } from '../lib/highlight';
import { detectPreviewKind, isSvgPreview, prettyFormatJson } from '../lib/sidebarLinks';
import type { SidebarDocumentPayload, SidebarOpenLinkOptions } from '../lib/sidebarContext';
import { detectDelimiter, parseDelimitedRows } from '../lib/delimited';
import { CodeBlock } from './CodeBlock';
import { DiffLines } from './DiffView';
import { FileTypeIcon } from './FileTypeIcon';
import { HtmlPreviewFrame } from './HtmlPreviewFrame';
import { MarkdownView } from './MarkdownView';
import { SpreadsheetViewer } from './sidebar/SpreadsheetViewer';

const GenUiSurface = lazy(() => import('../genui/GenUiSurface').then(m => ({ default: m.GenUiSurface })));
const KnowledgeArtifactBlock = lazy(() => import('../knowledge/components/KnowledgeArtifactBlock'));

type DocPayload = Extract<SidebarDocumentPayload, { kind: 'document' }>;

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocumentSidebarViewer({
  doc,
  active,
  workspacePath,
  onOpenFile,
  onOpenLink,
  onFollowUp,
  onSelectVersion,
}: {
  doc: DocPayload;
  active: boolean;
  workspacePath?: string;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenLink?: (url: string, options?: SidebarOpenLinkOptions) => void;
  onFollowUp?: (text: string) => void;
  onSelectVersion?: (version: number) => void;
}) {
  const versions = doc.canvas?.versions;
  const activeCanvas = useMemo(() => {
    if (!versions?.length) return null;
    const requested = doc.canvas?.version ?? versions.length;
    return versions[Math.min(Math.max(1, requested), versions.length) - 1] ?? null;
  }, [versions, doc.canvas?.version]);

  const title = activeCanvas?.title ?? doc.title;
  const content = activeCanvas?.code ?? doc.content;
  const language = activeCanvas?.language ?? doc.language ?? languageFromPath(doc.path ?? doc.title);
  const canvasKind = activeCanvas?.kind ?? doc.canvas?.canvasKind;
  const previewKind = useMemo(
    () => detectPreviewKind(doc.path ?? title, doc.mimeType, language),
    [doc.path, title, doc.mimeType, language],
  );
  const jsonInfo = useMemo(
    () => (previewKind === 'json' ? prettyFormatJson(content) : { formatted: content, changed: false }),
    [previewKind, content],
  );
  const parsedTable = useMemo(
    () => (previewKind === 'table' ? parseDelimitedRows(content, detectDelimiter(content, doc.mimeType ?? doc.path ?? title)) : null),
    [previewKind, content, doc.mimeType, doc.path, title],
  );
  const rows = parsedTable?.rows ?? [];

  const hasPreview = canvasKind === 'openui'
    || canvasKind === 'knowledge'
    || previewKind === 'markdown'
    || previewKind === 'html'
    || previewKind === 'diff'
    || (previewKind === 'table' && rows.length > 0);
  const hasJsonFormatToggle = previewKind === 'json' && jsonInfo.changed;
  const defaultMode: 'preview' | 'source' = hasPreview || hasJsonFormatToggle ? 'preview' : 'source';
  const [mode, setMode] = useState<'preview' | 'source'>(defaultMode);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const { copied, copyText } = useCopyFeedback();

  useEffect(() => {
    setMode(hasPreview || hasJsonFormatToggle ? 'preview' : 'source');
  }, [doc.path, doc.title, doc.canvas?.groupKey, hasPreview, hasJsonFormatToggle]);

  const shownMode = hasPreview || hasJsonFormatToggle ? mode : 'source';
  const previewLabel = canvasKind === 'openui' || canvasKind === 'knowledge'
    ? 'Rendered'
    : previewKind === 'table'
      ? 'Table'
      : previewKind === 'diff'
        ? 'Diff'
        : previewKind === 'json'
          ? 'Formatted'
          : 'Preview';
  const sourceLabel = previewKind === 'json' ? 'Raw' : 'Source';
  const codeText = previewKind === 'json' && shownMode === 'preview' ? jsonInfo.formatted : content;
  const byteSize = doc.bytes ?? new TextEncoder().encode(content).length;
  const downloadName = (doc.path ?? title).split(/[\\/]/).pop() || 'document.txt';
  const badge = canvasKind === 'openui'
    ? 'Generative UI'
    : canvasKind === 'knowledge'
      ? `Visual · ${language || 'diagram'}`
      : previewKind === 'diff'
        ? 'Diff'
        : language || previewKind;
  const href = `data:text/plain;charset=utf-8,${encodeURIComponent(content)}`;

  async function saveCopy() {
    setError('');
    setNotice('');
    try {
      const dest = await save({ title: 'Save copy', defaultPath: downloadName });
      if (!dest) return;
      await api.saveArtifactCopy(dest, content, 'text/plain');
      setNotice(`Saved ${dest}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <section className="sidebar-doc-view" hidden={!active} aria-label={`Document ${title}`}>
      <div className="file-bar sidebar-doc-bar">
        <span className="file-breadcrumb" title={doc.path ?? title}>
          <span className="file-breadcrumb-leaf">
            <FileTypeIcon path={doc.path ?? title} size={14} />
            <span>{title}</span>
          </span>
          <small className="sidebar-doc-meta">
            {badge}
            {byteSize ? ` · ${formatBytes(byteSize)}` : ''}
            {doc.line ? ` · Line ${doc.line}` : ''}
          </small>
        </span>
        <div className="file-bar-actions">
          {(hasPreview || hasJsonFormatToggle) && (
            <div className="sidebar-mode-toggle" role="group" aria-label={`${title} view mode`}>
              <button type="button" className={shownMode === 'preview' ? 'active' : ''} aria-pressed={shownMode === 'preview'} onClick={() => setMode('preview')}>{previewLabel}</button>
              <button type="button" className={shownMode === 'source' ? 'active' : ''} aria-pressed={shownMode === 'source'} onClick={() => setMode('source')}>{sourceLabel}</button>
            </div>
          )}
          {versions && versions.length > 1 && onSelectVersion && (
            <div className="canvas-versions sidebar-doc-versions" aria-label={`Version ${activeCanvas?.version ?? 1} of ${versions.length}`}>
              <button type="button" className="icon-button" aria-label="Previous version" disabled={(activeCanvas?.version ?? 1) <= 1} onClick={() => onSelectVersion((activeCanvas?.version ?? 1) - 1)}>
                <ChevronLeft size={14} />
              </button>
              <span aria-hidden="true">{activeCanvas?.version ?? 1}/{versions.length}</span>
              <button type="button" className="icon-button" aria-label="Next version" disabled={(activeCanvas?.version ?? 1) >= versions.length} onClick={() => onSelectVersion((activeCanvas?.version ?? 1) + 1)}>
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          {doc.path && workspacePath && onOpenFile && (
            <button type="button" className="icon-button" aria-label="Edit workspace file" title="Edit workspace file" onClick={() => onOpenFile(doc.path!, doc.line)}>
              <FileCode size={14} />
            </button>
          )}
          <button type="button" className="icon-button" aria-label={`Copy ${title}`} title="Copy source" onClick={() => void copyText('doc', codeText)}>
            {copied === 'doc' ? <Check size={14} className="text-success" /> : <Copy size={14} />}
          </button>
          {nativeAvailable ? (
            <button type="button" className="icon-button" aria-label={`Save ${title}`} title="Save copy" onClick={() => void saveCopy()}>
              <Download size={14} />
            </button>
          ) : (
            <a className="icon-button" aria-label={`Download ${title}`} title="Download" download={downloadName} href={href}>
              <Download size={14} />
            </a>
          )}
        </div>
      </div>

      {error && <div className="editor-error" role="alert">{error}</div>}
      {notice && <p className="sidebar-doc-notice" role="status">{notice}</p>}

      <div className="sidebar-doc-body">
        {shownMode === 'preview' && canvasKind === 'openui' && (
          <Suspense fallback={<p className="tree-loading" role="status">Rendering UI…</p>}>
            <div className="sidebar-doc-prose">
              <GenUiSurface code={content} onFollowUp={onFollowUp} />
            </div>
          </Suspense>
        )}
        {shownMode === 'preview' && canvasKind === 'knowledge' && (
          <Suspense fallback={<p className="tree-loading" role="status">Loading interactive view…</p>}>
            <div className="sidebar-doc-prose">
              <KnowledgeArtifactBlock
                language={language ?? ''}
                code={content}
                title={title}
                expanded
                conversationId={doc.canvas?.conversationId}
                messageId={activeCanvas?.messageId ?? doc.canvas?.messageId}
                onFollowUp={onFollowUp}
              />
            </div>
          </Suspense>
        )}
        {shownMode === 'preview' && !canvasKind && previewKind === 'markdown' && (
          <div className="sidebar-doc-prose">
            <MarkdownView
              content={content}
              workspacePath={workspacePath}
              onOpenFile={onOpenFile}
              onOpenLink={onOpenLink}
            />
          </div>
        )}
        {shownMode === 'preview' && previewKind === 'html' && (
          <div className="sidebar-html-stage">
            <HtmlPreviewFrame
              code={content}
              title={title}
              className="canvas-frame sidebar-html-frame"
              allowScripts={!isSvgPreview(doc.path ?? title, doc.mimeType, language)}
            />
          </div>
        )}
        {shownMode === 'preview' && previewKind === 'diff' && (
          <div className="diff-viewport sidebar-doc-diff">
            <DiffLines diff={content} path={doc.path ?? title} />
          </div>
        )}
        {shownMode === 'preview' && previewKind === 'table' && rows.length > 0 && (
          <SpreadsheetViewer
            title={title}
            sheets={[{
              name: title,
              rows,
              totalRows: rows.length,
              totalCols: rows[0]?.length ?? 0,
              truncated: Boolean(parsedTable?.truncated),
            }]}
            firstRowAsHeader
            truncated={Boolean(parsedTable?.truncated)}
          />
        )}
        {(shownMode === 'source' || (shownMode === 'preview' && previewKind === 'json')) && (
          <div className="sidebar-doc-code">
            <CodeBlock
              code={codeText}
              language={language ?? (previewKind === 'json' ? 'json' : undefined)}
              lineNumbers
              defaultWrap={previewKind === 'text'}
              ariaLabel={`${title} source`}
            />
          </div>
        )}
      </div>

      <footer className="editor-status">
        <span>{previewKind === 'html' && shownMode === 'preview' ? 'Sandboxed preview' : shownMode === 'preview' ? previewLabel : sourceLabel}</span>
        <span>{codeText.split('\n').length.toLocaleString()} lines</span>
        <span>{badge}</span>
      </footer>
    </section>
  );
}
