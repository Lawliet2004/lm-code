// Unified inline ArtifactCard chrome + ErrorBoundary + Fullscreen modal
// + inline source editor + Modify-with-AI revision bar for all Knowledge Work artifacts.

import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Code,
  Copy,
  Maximize2,
  MessageSquareText,
  PanelRight,
  Pencil,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type { KnowledgeArtifactSpec } from '../artifacts/schema';

export class ArtifactErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode; resetKey?: string },
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Artifact failed to render.' };
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    /* Handled gracefully by boundary fallback. */
  }

  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

const KIND_LABELS: Record<KnowledgeArtifactSpec['kind'], string> = {
  mermaid: 'Diagram',
  chart: 'Chart',
  flow: 'Interactive graph',
  flashcards: 'Flashcards',
  quiz: 'Quiz',
  template: 'Template',
  simulation: 'Simulation',
  sketch: 'Whiteboard',
};

export interface ArtifactCardProps {
  artifact: KnowledgeArtifactSpec;
  rawSource: string;
  repaired?: boolean;
  expanded?: boolean;
  saved?: boolean;
  onEditSource?: (nextSource: string) => void;
  onSaveWorkspace?: () => Promise<void> | void;
  onOpenCanvas?: () => void;
  onExplain?: () => void;
  onModify?: (instruction: string) => void;
  onRegenerate?: () => void;
  children: (expandedView: boolean) => ReactNode;
}

export function ArtifactCard({
  artifact,
  rawSource,
  repaired = false,
  expanded = false,
  saved = false,
  onEditSource,
  onSaveWorkspace,
  onOpenCanvas,
  onExplain,
  onModify,
  onRegenerate,
  children,
}: ArtifactCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftSource, setDraftSource] = useState(rawSource);
  const [fullscreen, setFullscreen] = useState(false);
  const [modifyOpen, setModifyOpen] = useState(false);
  const [modifyText, setModifyText] = useState('');
  const [copied, setCopied] = useState<'idle' | 'copied' | 'error'>('idle');
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setDraftSource(rawSource);
  }, [rawSource]);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const closeFullscreen = useCallback(() => {
    setFullscreen(false);
    requestAnimationFrame(() => fullscreenBtnRef.current?.focus());
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog) {
      if (fullscreen) {
        if (typeof dialog.showModal === 'function') {
          if (!dialog.open) dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      } else if (dialog.open || dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      }
    }
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [fullscreen, closeFullscreen]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(rawSource);
      setCopied('copied');
    } catch {
      setCopied('error');
    }
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied('idle'), 2000);
  }, [rawSource]);

  const handleSave = useCallback(async () => {
    if (!onSaveWorkspace || saving) return;
    setSaving(true);
    setSaveNote('');
    try {
      await onSaveWorkspace();
      setSaveNote('Saved to Knowledge Work workspace.');
    } catch {
      setSaveNote('Could not save artifact.');
    } finally {
      setSaving(false);
    }
  }, [onSaveWorkspace, saving]);

  const submitModify = () => {
    const text = modifyText.trim();
    if (!text || !onModify) return;
    onModify(text);
    setModifyText('');
    setModifyOpen(false);
  };

  return (
    <section
      className={`kw-card kw-card-${artifact.kind} ${expanded ? 'is-canvas' : ''}`}
      data-testid={`kw-artifact-${artifact.kind}`}
      aria-label={`${KIND_LABELS[artifact.kind]}: ${artifact.title}`}
    >
      {!expanded && (
        <header className="kw-card-header">
          <div className="kw-card-title-group">
            <button
              type="button"
              className="kw-icon-btn"
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand artifact' : 'Collapse artifact'}
              title={collapsed ? 'Expand' : 'Collapse'}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
            <span className="kw-kind-tag">{KIND_LABELS[artifact.kind]}</span>
            <strong className="kw-card-title">{artifact.title}</strong>
            {repaired && (
              <span className="kw-repaired-pill" title="Minor syntax issues repaired locally">
                repaired
              </span>
            )}
          </div>

          <div className="kw-card-actions" role="toolbar" aria-label="Artifact actions">
            {onEditSource && (
              <button
                type="button"
                className="kw-icon-btn"
                aria-label={editing ? 'Preview rendered view' : 'Edit source'}
                aria-pressed={editing}
                onClick={() => {
                  setCollapsed(false);
                  setEditing((v) => !v);
                }}
                title={editing ? 'Close source editor' : 'Edit source'}
              >
                {editing ? <Code size={14} /> : <Pencil size={14} />}
              </button>
            )}
            <button
              type="button"
              className="kw-icon-btn"
              aria-label={copied === 'copied' ? 'Copied source' : copied === 'error' ? 'Copy failed' : 'Copy source'}
              onClick={() => void handleCopy()}
              title={copied === 'copied' ? 'Copied' : copied === 'error' ? 'Copy failed' : 'Copy source'}
            >
              {copied === 'copied' ? <Check size={14} /> : <Copy size={14} />}
            </button>
            {onSaveWorkspace && (
              <button
                type="button"
                className="kw-icon-btn"
                aria-label={saved ? 'Saved to workspace' : 'Save to Knowledge Work workspace'}
                aria-pressed={saved}
                disabled={saving}
                onClick={() => void handleSave()}
                title={saved ? 'Saved to workspace' : 'Save to Knowledge Work workspace'}
              >
                {saved ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
              </button>
            )}
            {onOpenCanvas && (
              <button
                type="button"
                className="kw-icon-btn"
                aria-label="Open in side workspace"
                onClick={onOpenCanvas}
                title="Open in side workspace"
              >
                <PanelRight size={14} />
              </button>
            )}
            <button
              ref={fullscreenBtnRef}
              type="button"
              className="kw-action-btn kw-action-fullscreen"
              aria-label="Full-screen view"
              title="Open in full-screen view"
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 size={13} />
              <span>Fullscreen</span>
            </button>
          </div>
        </header>
      )}

      {!collapsed && (
        <>
          {editing && onEditSource && (
            <div className="kw-source-editor">
              <textarea
                aria-label="Edit artifact source"
                value={draftSource}
                rows={8}
                spellCheck={false}
                onChange={(e) => setDraftSource(e.target.value)}
              />
              <div className="kw-source-editor-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setDraftSource(rawSource);
                    setEditing(false);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    onEditSource(draftSource);
                    setEditing(false);
                  }}
                >
                  Apply changes
                </button>
              </div>
            </div>
          )}

          <div className="kw-card-body">
            <ArtifactErrorBoundary
              resetKey={rawSource}
              fallback={
                <div className="kw-engine-error" role="alert">
                  <p className="kw-engine-error-title">Could not display this artifact.</p>
                  <details className="kw-source-disclosure">
                    <summary>Inspect raw source</summary>
                    <pre className="kw-raw-pre">
                      <code>{rawSource}</code>
                    </pre>
                  </details>
                </div>
              }
            >
              {children(expanded)}
            </ArtifactErrorBoundary>
          </div>

          {(onExplain || onModify || onRegenerate || saveNote) && (
            <footer className="kw-card-footer">
              {(onExplain || onModify || onRegenerate) && (
                <div className="kw-card-ai-actions">
                  {onExplain && (
                    <button type="button" className="kw-mini-btn" onClick={onExplain}>
                      <MessageSquareText size={12} />
                      <span>Explain</span>
                    </button>
                  )}
                  {onModify && (
                    <button
                      type="button"
                      className="kw-mini-btn"
                      aria-expanded={modifyOpen}
                      onClick={() => setModifyOpen((v) => !v)}
                    >
                      <Sparkles size={12} />
                      <span>Modify with AI</span>
                    </button>
                  )}
                  {onRegenerate && (
                    <button type="button" className="kw-mini-btn" onClick={onRegenerate}>
                      <RefreshCw size={12} />
                      <span>Regenerate</span>
                    </button>
                  )}
                </div>
              )}
              {saveNote && (
                <span className="kw-status-note" role="status">
                  {saveNote}
                </span>
              )}
            </footer>
          )}

          {modifyOpen && onModify && (
            <form
              className="kw-modify-bar"
              onSubmit={(e) => {
                e.preventDefault();
                submitModify();
              }}
            >
              <input
                type="text"
                aria-label="Describe how to modify this artifact"
                placeholder="e.g. Add error handling and retry logic…"
                value={modifyText}
                onChange={(e) => setModifyText(e.target.value)}
                autoFocus
              />
              <button type="submit" className="primary" disabled={!modifyText.trim()}>
                Update artifact
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setModifyOpen(false)}
              >
                Cancel
              </button>
            </form>
          )}
        </>
      )}

      {fullscreen && (
        <dialog
          ref={dialogRef}
          className="kw-fullscreen-dialog"
          aria-modal="true"
          aria-label={`Full-screen: ${artifact.title}`}
          onCancel={(e) => {
            e.preventDefault();
            e.stopPropagation();
            closeFullscreen();
          }}
          onClose={() => closeFullscreen()}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeFullscreen();
          }}
        >
          <div className="kw-fullscreen-modal" onMouseDown={(e) => e.stopPropagation()}>
            <header className="kw-fullscreen-header">
              <div className="kw-fullscreen-title-group">
                <span className="kw-kind-tag">{KIND_LABELS[artifact.kind]}</span>
                <h3>{artifact.title}</h3>
              </div>
              <div className="kw-card-actions">
                <button
                  type="button"
                  className="kw-action-btn"
                  onClick={() => void handleCopy()}
                  title="Copy source"
                >
                  {copied === 'copied' ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied === 'copied' ? 'Copied' : copied === 'error' ? 'Failed' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  className="kw-action-btn"
                  aria-label="Close full-screen view"
                  onClick={closeFullscreen}
                >
                  <X size={14} />
                  <span>Close</span>
                </button>
              </div>
            </header>
            <div className="kw-fullscreen-body">{children(true)}</div>
          </div>
        </dialog>
      )}
    </section>
  );
}
