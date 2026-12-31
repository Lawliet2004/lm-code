import {
  Suspense,
  createContext,
  lazy,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, History, Pencil, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  suggestedEditedName,
  type ImageEditHistory,
  type ImageEditState,
} from '../lib/imageEditor';
import type { ImageEditorSavePayload } from './ImageEditor';

const ImageEditor = lazy(() => import('./ImageEditor').then(m => ({ default: m.ImageEditor })));

export const ZOOM_LEVELS = [1, 2, 3.5] as const;

const DRAG_THRESHOLD_PX = 4;

export interface EditedImageAttachInput {
  name: string;
  imageUrl: string;
  size: number;
  editState: ImageEditState;
  baseImageUrl: string;
  baseSize: number;
}

export const ImageLightboxAttachContext = createContext<((input: EditedImageAttachInput) => boolean | void) | null>(null);

interface DragState {
  active: boolean;
  moved: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
}

interface PendingAnchor {
  relX: number;
  relY: number;
}

export interface ImagePreviewDialogProps {
  open: boolean;
  src?: string;
  alt?: string;
  editHistory?: ImageEditHistory;
  allowEdit?: boolean;
  /** Open in the editor. Leaving the editor closes the picture. */
  editOnly?: boolean;
  onSaveEdit?: (payload: ImageEditorSavePayload) => void;
  onRestoreVersion?: (target: 'previous' | 'original') => void;
  onAttachEdited?: (input: EditedImageAttachInput) => boolean | void;
  onClose: () => void;
}

function emptyDragState(): DragState {
  return {
    active: false,
    moved: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
  };
}

export function ImagePreviewDialog({
  open,
  src,
  alt,
  editHistory,
  allowEdit = true,
  editOnly = false,
  onSaveEdit,
  onRestoreVersion,
  onAttachEdited,
  onClose,
}: ImagePreviewDialogProps) {
  const contextAttach = useContext(ImageLightboxAttachContext);
  const attachHandler = onAttachEdited ?? contextAttach ?? undefined;

  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const restoreMenuRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState>(emptyDragState());
  const suppressClickRef = useRef(false);
  const closingRef = useRef(false);
  const pendingAnchorRef = useRef<PendingAnchor | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const [zoomLevel, setZoomLevel] = useState(0);
  const [fitSize, setFitSize] = useState<{ width: number; height: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [editing, setEditing] = useState(editOnly);
  const [editorRevision, setEditorRevision] = useState(0);
  const [showRestoreMenu, setShowRestoreMenu] = useState(false);
  const [statusToast, setStatusToast] = useState('');

  const label = alt || 'Image preview';
  const zoom = ZOOM_LEVELS[zoomLevel];
  const isZoomed = zoomLevel > 0;
  const isMaxZoom = zoomLevel === ZOOM_LEVELS.length - 1;
  const isEdited = Boolean(editHistory && src && editHistory.originalImageUrl !== src);
  const hasPrevious = Boolean(onRestoreVersion && (editHistory?.savedHistory.length ?? 0) > 0);
  const hasOriginal = Boolean(onRestoreVersion && isEdited);
  const canRestoreInView = hasPrevious || hasOriginal;
  const saveLabel = onSaveEdit ? 'Save' : attachHandler ? 'Attach to reply' : 'Download';

  const flashToast = useCallback((message: string) => {
    setStatusToast(message);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusToast('');
      statusTimerRef.current = null;
    }, 1800);
  }, []);

  const resetView = useCallback(() => {
    setZoomLevel(0);
    setFitSize(null);
    setIsDragging(false);
    setShowRestoreMenu(false);
    dragRef.current = emptyDragState();
    pendingAnchorRef.current = null;
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = 0;
      viewportRef.current.scrollTop = 0;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || !src) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    resetView();
    suppressClickRef.current = false;
    closingRef.current = false;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
    return () => {
      if (!open) {
        closingRef.current = true;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        closingRef.current = false;
      }
    };
  }, [open, src, resetView]);

  // Ensure dialog resets edit mode cleanly when closed and re-opened.
  useEffect(() => {
    if (!open) {
      setEditing(false);
      setShowRestoreMenu(false);
      setStatusToast('');
      const dialog = dialogRef.current;
      if (dialog?.open) {
        closingRef.current = true;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        closingRef.current = false;
      }
    }
  }, [open]);

  // Also close the native <dialog> if unmounted while open.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog?.open) {
        closingRef.current = true;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        closingRef.current = false;
      }
    };
  }, []);

  useEffect(() => {
    if (!open || !showRestoreMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!restoreMenuRef.current?.contains(event.target as Node | null)) {
        setShowRestoreMenu(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open, showRestoreMenu]);

  useEffect(() => {
    if (!open || editing) return;
    const onResize = () => {
      if (zoomLevel === 0) {
        setFitSize(null);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, editing, zoomLevel]);

  useLayoutEffect(() => {
    if (!open || editing) return;
    const viewport = viewportRef.current;
    const img = imgRef.current;
    if (!viewport || !img) return;

    if (zoomLevel === 0) {
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
      pendingAnchorRef.current = null;
      return;
    }

    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;

    const imgWidth = fitSize ? Math.round(fitSize.width * zoom) : img.offsetWidth;
    const imgHeight = fitSize ? Math.round(fitSize.height * zoom) : img.offsetHeight;
    if (imgWidth <= 0 || imgHeight <= 0) return;

    viewport.scrollLeft = Math.max(0, anchor.relX * imgWidth - viewport.clientWidth / 2);
    viewport.scrollTop = Math.max(0, anchor.relY * imgHeight - viewport.clientHeight / 2);
  }, [open, editing, zoomLevel, fitSize, zoom]);

  const zoomFromPoint = useCallback(
    (clientX?: number, clientY?: number) => {
      const img = imgRef.current;
      const nextLevel = isMaxZoom ? 0 : zoomLevel + 1;

      if (nextLevel === 0) {
        pendingAnchorRef.current = null;
        setZoomLevel(0);
        setFitSize(null);
        return;
      }

      if (img) {
        const rect = img.getBoundingClientRect();
        if (zoomLevel === 0 && rect.width > 0 && rect.height > 0) {
          setFitSize({ width: rect.width, height: rect.height });
        }
        if (clientX !== undefined && clientY !== undefined && rect.width > 0 && rect.height > 0) {
          pendingAnchorRef.current = {
            relX: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
            relY: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
          };
        } else {
          pendingAnchorRef.current = { relX: 0.5, relY: 0.5 };
        }
      }

      setZoomLevel(nextLevel);
    },
    [isMaxZoom, zoomLevel],
  );

  const handleEnterEdit = () => {
    resetView();
    setEditing(true);
    setEditorRevision(rev => rev + 1);
  };

  const handleEditorSave = (payload: ImageEditorSavePayload) => {
    if (onSaveEdit) {
      onSaveEdit(payload);
      setEditing(false);
      flashToast('Edits saved');
      return;
    }
    if (attachHandler) {
      const accepted = attachHandler({
        name: suggestedEditedName(alt),
        imageUrl: payload.imageUrl,
        size: payload.size,
        editState: payload.editState,
        baseImageUrl: payload.baseImageUrl,
        baseSize: payload.baseSize,
      });
      if (accepted === false) return;
      setEditing(false);
      onClose();
      return;
    }
    // Standalone fallback: download edited PNG.
    const link = document.createElement('a');
    link.href = payload.imageUrl;
    link.download = suggestedEditedName(alt);
    link.click();
    setEditing(false);
    flashToast('Downloaded edited image');
  };

  const handleRestore = (target: 'previous' | 'original') => {
    setShowRestoreMenu(false);
    onRestoreVersion?.(target);
    setEditorRevision(rev => rev + 1);
    flashToast(target === 'original' ? 'Restored original image' : 'Restored previous image');
  };

  const handleBackdropClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (editing) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (event.target === event.currentTarget) {
      onClose();
    }
  };

  const handleImageClick = (event: ReactMouseEvent<HTMLImageElement>) => {
    event.stopPropagation();
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    zoomFromPoint(event.clientX, event.clientY);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (!isZoomed || event.button !== 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    suppressClickRef.current = false;
    dragRef.current = {
      active: true,
      moved: false,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScrollLeft: viewport.scrollLeft,
      startScrollTop: viewport.scrollTop,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== event.pointerId) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setIsDragging(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
    }

    viewport.scrollLeft = drag.startScrollLeft - dx;
    viewport.scrollTop = drag.startScrollTop - dy;
  };

  const finishDrag = (event: ReactPointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== event.pointerId) return;
    if (drag.moved) {
      suppressClickRef.current = true;
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    dragRef.current = emptyDragState();
    setIsDragging(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (editing) return;
    if (event.key === 'Escape' && showRestoreMenu) {
      event.preventDefault();
      event.stopPropagation();
      setShowRestoreMenu(false);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      if (!isMaxZoom) zoomFromPoint();
    } else if (event.key === '-' || event.key === '0') {
      event.preventDefault();
      if (isZoomed) resetView();
    } else if ((event.key === 'Enter' || event.key === ' ') && event.target === imgRef.current) {
      event.preventDefault();
      zoomFromPoint();
    }
  };

  if (!open || !src || typeof document === 'undefined') return null;

  const imgStyle: CSSProperties | undefined =
    isZoomed && fitSize
      ? {
          width: `${Math.round(fitSize.width * zoom)}px`,
          height: `${Math.round(fitSize.height * zoom)}px`,
          maxWidth: 'none',
          maxHeight: 'none',
        }
      : undefined;

  const zoomState = isMaxZoom ? 'max' : isZoomed ? 'zoomed' : 'fit';
  const zoomHintLabel = isMaxZoom
    ? 'Click to reset size'
    : isZoomed
      ? 'Click to zoom in further, or drag/scroll to pan'
      : 'Click to zoom in';

  return createPortal(
    <dialog
      ref={dialogRef}
      className="image-lightbox-overlay"
      aria-label={label}
      onCancel={event => {
        event.preventDefault();
        if (editing && !editOnly) {
          setEditing(false);
        } else if (showRestoreMenu) {
          setShowRestoreMenu(false);
        } else {
          onClose();
        }
      }}
      onClose={() => {
        if (!closingRef.current) onClose();
      }}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      {editing ? (
        <Suspense fallback={<div className="image-lightbox-stage"><p>Loading editor…</p></div>}>
          <ImageEditor
            key={`${editorRevision}-${src.slice(-24)}`}
            src={src}
            alt={label}
            editHistory={editHistory}
            saveLabel={saveLabel}
            onSave={handleEditorSave}
            onRestoreVersion={onRestoreVersion ? handleRestore : undefined}
            onCancel={() => editOnly ? onClose() : setEditing(false)}
          />
        </Suspense>
      ) : (
        <>
          <div
            className="image-lightbox-stage"
            data-zoom-level={zoomLevel}
            data-zoom-state={zoomState}
            onClick={handleBackdropClick}
          >
            <div
              className={`image-lightbox-frame${isZoomed ? ' is-zoomed' : ''}${isDragging ? ' is-dragging' : ''}`}
              data-zoom-state={zoomState}
            >
              <div
                ref={viewportRef}
                className={`image-lightbox-viewport${isZoomed ? ' is-zoomed' : ''}${isDragging ? ' is-dragging' : ''}`}
              >
                <img
                  ref={imgRef}
                  src={src}
                  alt={label}
                  className="lightbox-img"
                  data-zoom-state={zoomState}
                  draggable={false}
                  style={imgStyle}
                  tabIndex={0}
                  title={zoomHintLabel}
                  onClick={handleImageClick}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={finishDrag}
                  onPointerCancel={finishDrag}
                />
              </div>
              <span className="lightbox-zoom-hint" aria-hidden="true">
                {isMaxZoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
                {isZoomed && <span>{zoom}×</span>}
              </span>
            </div>
            {alt && (
              <div className="lightbox-caption-row">
                <p className="lightbox-caption">{alt}</p>
                {isEdited && <span className="lightbox-edited-badge">Edited</span>}
              </div>
            )}
          </div>

          <div className="lightbox-top-actions">
            {canRestoreInView && (
              <div ref={restoreMenuRef} className="lightbox-action-wrap">
                <button
                  type="button"
                  className={`lightbox-action-pill${showRestoreMenu ? ' is-open' : ''}`}
                  aria-label="Restore image"
                  aria-expanded={showRestoreMenu}
                  aria-haspopup="menu"
                  onClick={() => setShowRestoreMenu(curr => !curr)}
                >
                  <History size={14} strokeWidth={1.9} />
                  <span>Restore</span>
                  <ChevronDown size={12} strokeWidth={2} />
                </button>
                {showRestoreMenu && (
                  <div className="image-editor-menu is-align-right" role="menu" aria-label="Restore image versions">
                    {hasPrevious && (
                      <button
                        type="button"
                        role="menuitem"
                        className="image-editor-menu-item"
                        onClick={() => handleRestore('previous')}
                      >
                        <span className="image-editor-menu-item-main">
                          <History size={14} />
                          <span>Restore previous image</span>
                        </span>
                      </button>
                    )}
                    {hasOriginal && (
                      <button
                        type="button"
                        role="menuitem"
                        className="image-editor-menu-item"
                        onClick={() => handleRestore('original')}
                      >
                        <span className="image-editor-menu-item-main">
                          <RotateCcw size={14} />
                          <span>Restore original image</span>
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {allowEdit && (
              <button
                type="button"
                className="lightbox-action-pill"
                aria-label="Edit image"
                onClick={handleEnterEdit}
              >
                <Pencil size={14} strokeWidth={1.9} />
                <span>Edit</span>
              </button>
            )}

            <button
              type="button"
              className="lightbox-close-btn"
              onClick={onClose}
              aria-label="Close preview"
            >
              <X size={18} />
            </button>
          </div>

          {statusToast && (
            <div className="lightbox-status-toast" role="status">
              {statusToast}
            </div>
          )}
        </>
      )}
    </dialog>,
    document.body,
  );
}

export function ImageLightbox({ src, alt }: { src?: string; alt?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  if (!src) return <span className="image-reference">Image: {alt || 'image'}</span>;
  return (
    <>
      <button
        type="button"
        className="image-preview-wrapper"
        onClick={() => setIsOpen(true)}
        aria-label={`Enlarge ${alt || 'image'}`}
        title="Enlarge image"
      >
        <img src={src} alt={alt || 'Image preview'} className="image-preview-thumb" />
      </button>
      <ImagePreviewDialog open={isOpen} src={isOpen ? src : undefined} alt={alt} onClose={() => setIsOpen(false)} />
    </>
  );
}
