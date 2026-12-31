import { useEffect, useMemo, useState } from 'react';
import { FileCode } from 'lucide-react';
import { api, errorMessage, nativeAvailable, type FilePreviewPayload } from '../../lib/api';
import { detectDelimiter, parseDelimitedRows } from '../../lib/delimited';
import { languageFromPath } from '../../lib/highlight';
import { detectPreviewKind, isSvgPreview, prettyFormatJson } from '../../lib/sidebarLinks';
import type { SidebarOpenLinkOptions } from '../../lib/sidebarContext';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { CodeBlock } from '../CodeBlock';
import { DiffLines } from '../DiffView';
import { HtmlPreviewFrame } from '../HtmlPreviewFrame';
import { MarkdownView } from '../MarkdownView';
import { PdfSidebarViewer } from '../PdfSidebarViewer';
import { MediaViewer } from '../media/MediaViewer';
import { mediaKindOf } from '../../lib/media';
import type { AttachContext } from '../../lib/quotes';
import { ArchiveSidebarViewer, BinaryInfoViewer } from './ExtraSidebarViewers';
import { ImageSidebarViewer } from './ImageSidebarViewer';
import { PresentationSidebarViewer } from './PresentationSidebarViewer';
import { formatBytes, SidebarNotice, SidebarViewerHeader } from './SidebarChrome';
import { SpreadsheetViewer } from './SpreadsheetViewer';
import { WordDocumentViewer } from './WordDocumentViewer';

interface UniversalFileViewerProps {
  root: string;
  path: string;
  active: boolean;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenLink?: (url: string, options?: SidebarOpenLinkOptions) => void;
  onAttachImage?: (attachment: { name: string; dataUrl: string }) => void;
  onAttachContext?: AttachContext;
  /** An export or edit added a file to the project. */
  onCreated?: () => void;
  /** Called when a user clicks Edit on a UTF-8 editable text file opened here. */
  onSwitchToEditor?: () => void;
}

export function UniversalFileViewer(props: UniversalFileViewerProps) {
  const kind = mediaKindOf(props.path);
  // Recordings stream from disk. The other formats are read and converted.
  return kind === 'video' || kind === 'audio' ? <MediaViewer key={`${props.root}\n${props.path}`} {...props} /> : <FileViewer {...props} />;
}

function FileViewer({
  root,
  path,
  active,
  onOpenFile,
  onOpenLink,
  onAttachImage,
  onAttachContext,
  onCreated,
  onSwitchToEditor,
}: UniversalFileViewerProps) {
  const [reloadSeq, setReloadSeq] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payload, setPayload] = useState<FilePreviewPayload | null>(null);
  const [wordMode, setWordMode] = useState<'preview' | 'source'>('preview');
  const [deckMode, setDeckMode] = useState<'single' | 'all'>('single');
  const [textMode, setTextMode] = useState<'preview' | 'source'>('preview');
  const { copied, copyText } = useCopyFeedback();

  const title = path.split(/[\\/]/).pop() || path;
  const fullPath = `${root}/${path}`;

  useEffect(() => {
    if (!nativeAvailable) {
      setError('Open the desktop application to preview local workspace files.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setPayload(null);
    setWordMode('preview');
    setDeckMode('single');
    setTextMode('preview');
    api.editorPreviewFile(root, path)
      .then(result => {
        if (!cancelled) setPayload(result);
      })
      .catch(e => {
        if (!cancelled) setError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [root, path, reloadSeq]);

  const reload = () => setReloadSeq(n => n + 1);
  const openExternal = nativeAvailable
    ? () => void api.openWorkspacePath(fullPath, root).catch(e => setError(errorMessage(e)))
    : undefined;

  const textPreviewKind = useMemo(() => {
    if (!payload || payload.kind !== 'text') return 'text';
    return detectPreviewKind(path, undefined, languageFromPath(path));
  }, [payload, path]);

  const parsedTable = useMemo(() => {
    if (!payload || payload.kind !== 'text' || textPreviewKind !== 'table') return null;
    const delim = detectDelimiter(payload.content, path);
    return parseDelimitedRows(payload.content, delim);
  }, [payload, textPreviewKind, path]);

  // Large pictures, and formats the web view does not know, show a copy.
  const unreadable = payload?.kind === 'binary' && mediaKindOf(path) === 'image';
  const [picture, setPicture] = useState<string>();
  useEffect(() => {
    setPicture(undefined);
    if (!unreadable) return;
    let live = true;
    api.mediaThumbnail(root, path, 2400).then(image => { if (live) setPicture(image); }).catch(() => {});
    return () => { live = false; };
  }, [unreadable, root, path, reloadSeq]);

  const jsonInfo = useMemo(() => {
    if (!payload || payload.kind !== 'text' || textPreviewKind !== 'json') return null;
    return prettyFormatJson(payload.content);
  }, [payload, textPreviewKind]);

  // Image and PDF delegate to dedicated full-featured chrome components.
  if (!loading && payload && (payload.kind === 'image' || (payload.kind === 'binary' && picture))) {
    return (
      <ImageSidebarViewer
        title={title}
        src={payload.kind === 'image' ? `data:${payload.mimeType};base64,${payload.base64}` : picture!}
        mimeType={payload.mimeType}
        sizeBytes={payload.sizeBytes}
        width={payload.kind === 'image' ? payload.width : undefined}
        height={payload.kind === 'image' ? payload.height : undefined}
        root={root}
        path={path}
        active={active}
        onReload={reload}
        reloading={loading}
        onAttachImage={onAttachImage}
        onAttachContext={onAttachContext}
        onOpenFile={onOpenFile}
        onCreated={onCreated}
      />
    );
  }

  if (!loading && payload?.kind === 'pdf') {
    return (
      <PdfSidebarViewer
        title={title}
        mediaUrl={`data:${payload.mimeType};base64,${payload.base64}`}
        root={root}
        path={path}
        bytes={payload.sizeBytes}
        active={active}
      />
    );
  }

  const meta = payload
    ? [
        payload.detectedFormat.toUpperCase(),
        formatBytes(payload.sizeBytes),
        payload.kind === 'spreadsheet'
          ? `${payload.sheets.length} ${payload.sheets.length === 1 ? 'sheet' : 'sheets'}`
          : payload.kind === 'presentation'
            ? `${payload.slides.length} ${payload.slides.length === 1 ? 'slide' : 'slides'}`
            : payload.kind === 'text'
              ? `${payload.encoding}${payload.truncated ? ' · truncated' : ''}`
              : '',
      ].filter(Boolean).join(' · ')
    : undefined;

  const copyPayload = (() => {
    if (!payload) return null;
    if (payload.kind === 'word') return { label: 'Copy document text', text: payload.plainText };
    if (payload.kind === 'presentation') {
      const text = payload.slides
        .map(s => {
          const body = s.blocks
            .map(b => b.kind === 'table' ? b.rows.map(r => r.join('\t')).join('\n') : b.text)
            .join('\n');
          return `Slide ${s.number}: ${s.title}\n${body}${s.notes ? `\nNotes: ${s.notes}` : ''}`;
        })
        .join('\n\n');
      return { label: 'Copy presentation text', text };
    }
    if (payload.kind === 'text') return { label: 'Copy file text', text: payload.content };
    return { label: 'Copy path', text: fullPath };
  })();

  const hasTextPreview = payload?.kind === 'text' && (
    textPreviewKind === 'markdown'
    || textPreviewKind === 'html'
    || textPreviewKind === 'diff'
    || (textPreviewKind === 'table' && Boolean(parsedTable?.rows.length))
    || (textPreviewKind === 'json' && Boolean(jsonInfo?.changed))
  );

  return (
    <section className="sidebar-doc-view" hidden={!active} aria-label={`Preview ${path}`}>
      <SidebarViewerHeader
        title={title}
        iconPath={path}
        fullPath={fullPath}
        meta={meta}
        copyLabel={copyPayload?.label}
        copied={copied === 'preview'}
        onCopy={copyPayload ? () => void copyText('preview', copyPayload.text) : undefined}
        onOpenExternal={openExternal}
        onReload={reload}
        reloading={loading}
      >
        {payload?.kind === 'word' && (
          <div className="sidebar-mode-toggle" role="group" aria-label={`${title} view mode`}>
            <button type="button" className={wordMode === 'preview' ? 'active' : ''} aria-pressed={wordMode === 'preview'} onClick={() => setWordMode('preview')}>Document</button>
            <button type="button" className={wordMode === 'source' ? 'active' : ''} aria-pressed={wordMode === 'source'} onClick={() => setWordMode('source')}>Text</button>
          </div>
        )}
        {payload?.kind === 'presentation' && (
          <div className="sidebar-mode-toggle" role="group" aria-label={`${title} layout`}>
            <button type="button" className={deckMode === 'single' ? 'active' : ''} aria-pressed={deckMode === 'single'} onClick={() => setDeckMode('single')}>Slide</button>
            <button type="button" className={deckMode === 'all' ? 'active' : ''} aria-pressed={deckMode === 'all'} onClick={() => setDeckMode('all')}>All</button>
          </div>
        )}
        {payload?.kind === 'text' && hasTextPreview && (
          <div className="sidebar-mode-toggle" role="group" aria-label={`${title} view mode`}>
            <button type="button" className={textMode === 'preview' ? 'active' : ''} aria-pressed={textMode === 'preview'} onClick={() => setTextMode('preview')}>
              {textPreviewKind === 'table' ? 'Table' : textPreviewKind === 'json' ? 'Formatted' : textPreviewKind === 'diff' ? 'Diff' : 'Preview'}
            </button>
            <button type="button" className={textMode === 'source' ? 'active' : ''} aria-pressed={textMode === 'source'} onClick={() => setTextMode('source')}>Source</button>
          </div>
        )}
        {payload?.kind === 'text' && payload.editable && onSwitchToEditor && (
          <button type="button" className="file-open" onClick={onSwitchToEditor} title="Switch to editor">
            <FileCode size={13} /> Edit
          </button>
        )}
      </SidebarViewerHeader>

      <SidebarNotice error={error} onRetry={reload} retrying={loading} />

      {loading && <p className="tree-loading" role="status">Opening {title}…</p>}

      {!loading && payload && (
        <div className="sidebar-doc-body">
          {payload.kind === 'spreadsheet' && (
            <SpreadsheetViewer
              title={title}
              sheets={payload.sheets}
              firstRowAsHeader
              truncated={payload.truncated}
              note={payload.convertedFrom ? `Converted from .${payload.convertedFrom}` : payload.note}
            />
          )}
          {payload.kind === 'word' && (
            <WordDocumentViewer
              title={title}
              docTitle={payload.title}
              author={payload.author}
              modified={payload.modified}
              blocks={payload.blocks}
              plainText={payload.plainText}
              truncated={payload.truncated}
              convertedFrom={payload.convertedFrom}
              mode={wordMode}
            />
          )}
          {payload.kind === 'presentation' && (
            <PresentationSidebarViewer
              title={title}
              slides={payload.slides}
              width={payload.width}
              height={payload.height}
              truncated={payload.truncated}
              convertedFrom={payload.convertedFrom}
              viewMode={deckMode}
            />
          )}
          {payload.kind === 'media' && (
            <MediaViewer root={root} path={path} active={active} onOpenFile={onOpenFile} onAttachImage={onAttachImage} onAttachContext={onAttachContext} onCreated={onCreated} />
          )}
          {payload.kind === 'archive' && (
            <ArchiveSidebarViewer
              title={title}
              entries={payload.entries}
              entryCount={payload.entryCount}
              truncated={payload.truncated}
            />
          )}
          {payload.kind === 'binary' && (
            <BinaryInfoViewer
              title={title}
              detectedFormat={payload.detectedFormat}
              mimeType={payload.mimeType}
              sizeBytes={payload.sizeBytes}
              sha256={payload.sha256}
              hexPreview={payload.hexPreview}
              previewBytes={payload.previewBytes}
              note={payload.note}
              onOpenExternal={openExternal}
            />
          )}
          {payload.kind === 'text' && (
            <>
              {textMode === 'preview' && textPreviewKind === 'markdown' ? (
                <div className="sidebar-doc-prose">
                  <MarkdownView content={payload.content} workspacePath={root} onOpenFile={onOpenFile} onOpenLink={onOpenLink} />
                </div>
              ) : textMode === 'preview' && textPreviewKind === 'html' ? (
                <div className="sidebar-html-stage">
                  <HtmlPreviewFrame code={payload.content} title={title} className="canvas-frame sidebar-html-frame" allowScripts={!isSvgPreview(path)} />
                </div>
              ) : textMode === 'preview' && textPreviewKind === 'diff' ? (
                <div className="diff-viewport sidebar-doc-diff">
                  <DiffLines diff={payload.content} path={path} />
                </div>
              ) : textMode === 'preview' && textPreviewKind === 'table' && parsedTable?.rows.length ? (
                <SpreadsheetViewer
                  title={title}
                  sheets={[{ name: title, rows: parsedTable.rows, totalRows: parsedTable.rows.length, totalCols: parsedTable.rows[0]?.length ?? 0, truncated: parsedTable.truncated }]}
                  firstRowAsHeader
                  truncated={parsedTable.truncated}
                />
              ) : (
                <div className="sidebar-doc-code">
                  <CodeBlock
                    code={textMode === 'preview' && textPreviewKind === 'json' && jsonInfo ? jsonInfo.formatted : payload.content}
                    language={languageFromPath(path) ?? (textPreviewKind === 'json' ? 'json' : undefined)}
                    lineNumbers
                    defaultWrap={textPreviewKind === 'text'}
                    ariaLabel={`${title} source`}
                  />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!loading && payload && (
        <footer className="editor-status">
          <span>
            {payload.kind === 'spreadsheet'
              ? 'Spreadsheet preview'
              : payload.kind === 'word'
                ? (wordMode === 'source' ? 'Extracted plain text' : 'Document preview')
                : payload.kind === 'presentation'
                  ? 'Slide deck preview'
                  : payload.kind === 'media'
                    ? `${payload.mediaKind === 'audio' ? 'Audio' : 'Video'} player`
                    : payload.kind === 'archive'
                      ? 'Archive listing (no extraction)'
                      : payload.kind === 'binary'
                        ? 'Read-only binary inspector'
                        : payload.kind === 'text' && payload.truncated
                          ? 'Read-only partial preview'
                          : 'Read-only text preview'}
          </span>
          <span>{payload.detectedFormat.toUpperCase()}</span>
          <span>{formatBytes(payload.sizeBytes)}</span>
        </footer>
      )}
    </section>
  );
}
