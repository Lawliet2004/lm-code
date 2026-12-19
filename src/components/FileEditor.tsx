import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Copy, ExternalLink, RotateCw, Save } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { languageFromPath } from '../lib/highlight';
import { detectPreviewKind, hasCodeMirrorGrammar, isSvgPreview, prettyFormatJson } from '../lib/sidebarLinks';
import type { SidebarOpenLinkOptions } from '../lib/sidebarContext';
import { detectDelimiter, parseDelimitedRows } from '../lib/delimited';
import { CodeBlock } from './CodeBlock';
import { DiffLines } from './DiffView';
import { FileTypeIcon } from './FileTypeIcon';
import { HtmlPreviewFrame } from './HtmlPreviewFrame';
import { MarkdownView } from './MarkdownView';
import { SpreadsheetViewer } from './sidebar/SpreadsheetViewer';
import type { DialogOptions, DialogResult } from './WorkspaceDialog';

const CodeEditor = lazy(() => import('./CodeEditor').then(module => ({ default: module.CodeEditor })));
const UniversalFileViewer = lazy(() => import('./sidebar/UniversalFileViewer').then(module => ({ default: module.UniversalFileViewer })));

export interface EditorHandle { save: () => Promise<boolean>; dirty: () => boolean; saving: () => boolean }
export function FileEditor({ root, path, active, focusLine, onDirty, onSaved, register, requestDialog, onOpenFile, onOpenLink }: {
  root: string; path: string; active: boolean;
  focusLine?: { line: number; seq: number } | null;
  onDirty: (dirty: boolean) => void; onSaved: () => void;
  register: (handle: EditorHandle | null) => void;
  requestDialog: (options: DialogOptions) => Promise<DialogResult>;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenLink?: (url: string, options?: SidebarOpenLinkOptions) => void;
}) {
  const previewKind = detectPreviewKind(path);
  const cmSupported = hasCodeMirrorGrammar(path);
  const hasRichPreview = previewKind === 'markdown'
    || previewKind === 'html'
    || previewKind === 'table'
    || previewKind === 'diff'
    || previewKind === 'json'
    || (previewKind === 'code' && !cmSupported);
  const defaultMode: 'preview' | 'edit' = (
    previewKind === 'markdown'
    || previewKind === 'table'
    || previewKind === 'diff'
    || (previewKind === 'code' && !cmSupported)
  ) ? 'preview' : 'edit';

  const [mode, setMode] = useState<'preview' | 'edit'>(defaultMode);
  const [loaded, setLoaded] = useState<{ content: string; sha256: string; ending: string; key: string } | null>(null);
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [fallbackPreview, setFallbackPreview] = useState(false);
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const current = useRef({ loaded, content, saving });
  current.current = { loaded, content, saving };
  const dirty = loaded !== null && content !== loaded.content;
  const savePromise = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  const onDirtyRef = useRef(onDirty);
  onDirtyRef.current = onDirty;

  useEffect(() => {
    setMode(defaultMode);
  }, [path, defaultMode]);

  // Jumping to a specific source line always switches to the editor.
  useEffect(() => {
    if (focusLine && focusLine.line > 0) setMode('edit');
  }, [focusLine?.line, focusLine?.seq]);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null); setError(''); setNotice(''); setFallbackPreview(false);
    api.editorRead(root, path).then(doc => {
      if (cancelled) return;
      const normalized = doc.content.replace(/\r\n/g, '\n');
      setContent(normalized);
      setLoaded({ content: normalized, sha256: doc.sha256, ending: doc.content.includes('\r\n') ? '\r\n' : '\n', key: `${root}:${path}:${reload}` });
      setCursor({ line: 1, column: 1 });
    }).catch(e => {
      if (cancelled) return;
      const msg = errorMessage(e);
      if (
        typeof api.editorPreviewFile === 'function'
        && /binary|not UTF-8|exceeds the 2 MiB|UTF-8 text files up to 2 MiB/i.test(msg)
      ) {
        setFallbackPreview(true);
      } else {
        setError(msg);
      }
    });
    return () => { cancelled = true; };
  }, [root, path, reload]);

  useEffect(() => { onDirtyRef.current(dirty); }, [dirty]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  function save(): Promise<boolean> {
    if (savePromise.current) return savePromise.current;
    const snapshot = current.current;
    if (!snapshot.loaded || snapshot.loaded.content === snapshot.content) return Promise.resolve(!!snapshot.loaded);
    setSaving(true); setError(''); setNotice('');
    const pending = api.editorSave(root, path, snapshot.content.replace(/\n/g, snapshot.loaded.ending), snapshot.loaded.sha256)
      .then(doc => {
        if (mounted.current) {
          setLoaded({ ...snapshot.loaded!, content: snapshot.content, sha256: doc.sha256 });
          setNotice('Saved'); onSaved();
        }
        // Typing can continue during a save; closing requires every edit saved.
        return current.current.content === snapshot.content;
      })
      .catch(e => { if (mounted.current) setError(errorMessage(e)); return false; })
      .finally(() => { savePromise.current = null; if (mounted.current) setSaving(false); });
    savePromise.current = pending;
    return pending;
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    register({ save: () => saveRef.current(), dirty: () => !!current.current.loaded && current.current.content !== current.current.loaded.content, saving: () => savePromise.current !== null });
    return () => register(null);
  }, [register]);

  async function reloadFile() {
    if (saving) return;
    if (dirty) {
      const result = await requestDialog({ title: 'Reload file?', message: `Reloading ${path} will discard your unsaved edits.`, confirm: 'Discard & reload', destructive: true });
      if (result.action !== 'confirm') return;
    }
    setReload(n => n + 1);
  }

  const rootName = root.split(/[\\/]/).filter(Boolean).pop();
  const pathParts = path.split('/').filter(Boolean);
  const fileName = pathParts.pop() ?? path;
  const shownMode = hasRichPreview ? mode : 'edit';
  const previewLabel = previewKind === 'table'
    ? 'Table'
    : previewKind === 'diff'
      ? 'Diff'
      : previewKind === 'json'
        ? 'Formatted'
        : previewKind === 'code'
          ? 'Highlighted'
          : 'Preview';
  const parsedTable = useMemo(
    () => (shownMode === 'preview' && previewKind === 'table' && loaded
      ? parseDelimitedRows(content, detectDelimiter(content, path))
      : null),
    [shownMode, previewKind, loaded, content, path],
  );
  const jsonText = useMemo(
    () => (shownMode === 'preview' && previewKind === 'json' && loaded ? prettyFormatJson(content).formatted : content),
    [shownMode, previewKind, loaded, content],
  );

  if (fallbackPreview) {
    return (
      <Suspense fallback={<p className="tree-loading" role="status">Opening preview…</p>}>
        <UniversalFileViewer
          root={root}
          path={path}
          active={active}
          onOpenFile={onOpenFile}
          onOpenLink={onOpenLink}
        />
      </Suspense>
    );
  }

  return <section className="file-view" hidden={!active} aria-label={`Editor ${path}`}>
    <div className="file-bar">
      <span className="file-breadcrumb" title={`${root}/${path}`}>
        {rootName && <><strong>{rootName}</strong><ChevronRight size={12} className="breadcrumb-sep" aria-hidden="true" /></>}
        {pathParts.map((segment, index) => <Fragment key={`${segment}-${index}`}><span>{segment}</span><ChevronRight size={12} className="breadcrumb-sep" aria-hidden="true" /></Fragment>)}
        <span className="file-breadcrumb-leaf"><FileTypeIcon path={path} size={14} /><span>{fileName}</span></span>
      </span>
      <div className="file-bar-actions">
        {hasRichPreview && loaded && (
          <div className="sidebar-mode-toggle" role="group" aria-label={`${fileName} view mode`}>
            <button type="button" className={shownMode === 'preview' ? 'active' : ''} aria-pressed={shownMode === 'preview'} onClick={() => setMode('preview')}>{previewLabel}</button>
            <button type="button" className={shownMode === 'edit' ? 'active' : ''} aria-pressed={shownMode === 'edit'} onClick={() => setMode('edit')}>Edit</button>
          </div>
        )}
        <button className="icon-button" aria-label="Copy file contents" disabled={!loaded} onClick={() => void navigator.clipboard.writeText(content).then(() => setNotice('Copied')).catch(e => setError(errorMessage(e)))}><Copy size={15} /></button>
        <button className="icon-button" aria-label="Open in external editor" onClick={() => void api.openWorkspacePath(`${root}/${path}`).catch(e => setError(errorMessage(e)))}><ExternalLink size={15} /></button>
        <button className="icon-button" aria-label="Reload file" disabled={saving} onClick={() => void reloadFile()}><RotateCw size={15} /></button>
        <button className="file-open" title="Save (Ctrl+S)" disabled={!dirty || saving} onClick={() => void save()}><Save size={14} />{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
    {error && <div className="editor-error" role="alert">{error}<button onClick={() => void reloadFile()} disabled={saving}>Reload from disk</button></div>}
    {!loaded && !error && <p className="tree-loading" role="status">Opening file…</p>}
    {loaded && shownMode === 'edit' && <Suspense fallback={<p role="status">Loading editor…</p>}><CodeEditor key={loaded.key} initialContent={content} path={path} focusLine={focusLine} onChange={value => { setContent(value); setNotice(''); }} onSave={() => void saveRef.current()} onCursor={(line, column) => setCursor({ line, column })} /></Suspense>}
    {loaded && shownMode === 'preview' && (
      <div className="sidebar-doc-body">
        {previewKind === 'markdown' && (
          <div className="sidebar-doc-prose">
            <MarkdownView
              content={content}
              workspacePath={root}
              onOpenFile={onOpenFile}
              onOpenLink={onOpenLink}
            />
          </div>
        )}
        {previewKind === 'html' && (
          <div className="sidebar-html-stage">
            <HtmlPreviewFrame
              code={content}
              title={fileName}
              className="canvas-frame sidebar-html-frame"
              allowScripts={!isSvgPreview(path)}
            />
          </div>
        )}
        {previewKind === 'diff' && (
          <div className="diff-viewport sidebar-doc-diff">
            <DiffLines diff={content} path={path} />
          </div>
        )}
        {previewKind === 'table' && (
          parsedTable && parsedTable.rows.length > 0 ? (
            <SpreadsheetViewer
              title={fileName}
              sheets={[{
                name: fileName,
                rows: parsedTable.rows,
                totalRows: parsedTable.rows.length,
                totalCols: parsedTable.rows[0]?.length ?? 0,
                truncated: parsedTable.truncated,
              }]}
              firstRowAsHeader
              truncated={parsedTable.truncated}
            />
          ) : <div className="sidebar-doc-code"><CodeBlock code={content} language="plaintext" lineNumbers ariaLabel={`${fileName} source`} /></div>
        )}
        {(previewKind === 'json' || previewKind === 'code') && (
          <div className="sidebar-doc-code">
            <CodeBlock
              code={previewKind === 'json' ? jsonText : content}
              language={languageFromPath(path) ?? (previewKind === 'json' ? 'json' : undefined)}
              lineNumbers
              ariaLabel={`${fileName} source`}
            />
          </div>
        )}
      </div>
    )}
    {loaded && <footer className="editor-status"><span role="status">{dirty ? 'Unsaved changes' : notice || 'Saved'}</span><span>{shownMode === 'edit' ? `Ln ${cursor.line}, Col ${cursor.column}` : `${content.split('\n').length.toLocaleString()} lines`}</span><span>UTF-8 · {loaded.ending === '\r\n' ? 'CRLF' : 'LF'}</span><span>{shownMode === 'edit' ? 'Ctrl+S save · Ctrl+F find' : previewLabel}</span></footer>}
  </section>;
}
