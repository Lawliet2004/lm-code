import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ImageLightbox,
  ImageLightboxAttachContext,
  ImagePreviewDialog,
  ZOOM_LEVELS,
} from './ImageLightbox';
import { FULL_CROP, type ImageEditHistory } from '../lib/imageEditor';

const SAMPLE_SRC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const EDITED_SRC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function mockImgRect(img: HTMLElement, width = 800, height = 500) {
  vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
    x: 100,
    y: 100,
    left: 100,
    top: 100,
    right: 100 + width,
    bottom: 100 + height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function drawOnFrame(x1 = 150, y1 = 150, x2 = 420, y2 = 340) {
  const frame = document.querySelector('.image-editor-canvas-frame') as HTMLDivElement;
  mockImgRect(frame, 800, 600);
  fireEvent.pointerDown(frame, { button: 0, pointerId: 1, clientX: x1, clientY: y1 });
  fireEvent.pointerMove(frame, { pointerId: 1, clientX: x2, clientY: y2 });
  fireEvent.pointerUp(frame, { pointerId: 1, clientX: x2, clientY: y2 });
}

describe('ImagePreviewDialog', () => {
  it('opens without a back button, displays the filename caption, and closes on blurred backdrop click', () => {
    const onClose = vi.fn();
    render(<ImagePreviewDialog open src={SAMPLE_SRC} alt="pasted-image.png" onClose={onClose} />);

    expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument();
    expect(screen.getByText('pasted-image.png')).toBeInTheDocument();

    const stage = document.querySelector('.image-lightbox-stage')!;
    fireEvent.click(stage);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cycles through multi-stage zoom on click and resets back to fit', () => {
    const onClose = vi.fn();
    render(<ImagePreviewDialog open src={SAMPLE_SRC} alt="diagram.png" onClose={onClose} />);

    const img = document.querySelector('.lightbox-img') as HTMLImageElement;
    mockImgRect(img, 600, 400);

    const stage = document.querySelector('.image-lightbox-stage')!;
    expect(stage).toHaveAttribute('data-zoom-state', 'fit');
    expect(stage).toHaveAttribute('data-zoom-level', '0');

    // First click: fit -> zoomed (2x)
    fireEvent.click(img, { clientX: 400, clientY: 300 });
    expect(stage).toHaveAttribute('data-zoom-state', 'zoomed');
    expect(stage).toHaveAttribute('data-zoom-level', '1');
    expect(img.style.width).toBe(`${Math.round(600 * ZOOM_LEVELS[1])}px`);
    expect(img.style.height).toBe(`${Math.round(400 * ZOOM_LEVELS[1])}px`);

    // Second click: zoomed (2x) -> max (3.5x)
    fireEvent.click(img, { clientX: 450, clientY: 320 });
    expect(stage).toHaveAttribute('data-zoom-state', 'max');
    expect(stage).toHaveAttribute('data-zoom-level', '2');
    expect(img.style.width).toBe(`${Math.round(600 * ZOOM_LEVELS[2])}px`);
    expect(img.style.height).toBe(`${Math.round(400 * ZOOM_LEVELS[2])}px`);

    // Third click: max -> fit
    fireEvent.click(img, { clientX: 450, clientY: 320 });
    expect(stage).toHaveAttribute('data-zoom-state', 'fit');
    expect(stage).toHaveAttribute('data-zoom-level', '0');
    expect(img.style.width).toBe('');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('pans zoomed image when dragging and does not trigger click-to-zoom or close on release', () => {
    const onClose = vi.fn();
    render(<ImagePreviewDialog open src={SAMPLE_SRC} alt="pan.png" onClose={onClose} />);

    const img = document.querySelector('.lightbox-img') as HTMLImageElement;
    const viewport = document.querySelector('.image-lightbox-viewport') as HTMLDivElement;
    mockImgRect(img, 600, 400);

    // Enter zoom level 1
    fireEvent.click(img, { clientX: 400, clientY: 300 });
    expect(document.querySelector('.image-lightbox-stage')).toHaveAttribute('data-zoom-level', '1');

    viewport.scrollLeft = 200;
    viewport.scrollTop = 150;

    fireEvent.pointerDown(img, { button: 0, pointerId: 1, clientX: 300, clientY: 250 });
    fireEvent.pointerMove(img, { pointerId: 1, clientX: 240, clientY: 200 });
    expect(viewport.scrollLeft).toBe(260);
    expect(viewport.scrollTop).toBe(200);
    expect(viewport.classList.contains('is-dragging')).toBe(true);

    fireEvent.pointerUp(img, { pointerId: 1, clientX: 240, clientY: 200 });
    expect(viewport.classList.contains('is-dragging')).toBe(false);

    // Trailing click after drag must not advance zoom or close dialog.
    fireEvent.click(img, { clientX: 240, clientY: 200 });
    expect(document.querySelector('.image-lightbox-stage')).toHaveAttribute('data-zoom-level', '1');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape cancel event and resets zoom when reopened', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ImagePreviewDialog open src={SAMPLE_SRC} alt="escape.png" onClose={onClose} />);

    const img = document.querySelector('.lightbox-img') as HTMLImageElement;
    mockImgRect(img, 500, 300);
    fireEvent.click(img);
    expect(document.querySelector('.image-lightbox-stage')).toHaveAttribute('data-zoom-level', '1');

    fireEvent(document.querySelector('dialog')!, new Event('cancel', { bubbles: false, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<ImagePreviewDialog open={false} src={SAMPLE_SRC} alt="escape.png" onClose={onClose} />);
    expect(document.querySelector('.image-lightbox-stage')).toBeNull();
    rerender(<ImagePreviewDialog open src={SAMPLE_SRC} alt="escape.png" onClose={onClose} />);
    expect(document.querySelector('.image-lightbox-stage')).toHaveAttribute('data-zoom-level', '0');
  });

  it('supports keyboard zoom and reset', () => {
    const onClose = vi.fn();
    render(<ImagePreviewDialog open src={SAMPLE_SRC} alt="keys.png" onClose={onClose} />);
    const dialog = document.querySelector('dialog')!;
    const stage = document.querySelector('.image-lightbox-stage')!;

    fireEvent.keyDown(dialog, { key: '+' });
    expect(stage).toHaveAttribute('data-zoom-level', '1');
    fireEvent.keyDown(dialog, { key: '=' });
    expect(stage).toHaveAttribute('data-zoom-level', '2');
    fireEvent.keyDown(dialog, { key: '0' });
    expect(stage).toHaveAttribute('data-zoom-level', '0');
  });
});

describe('ImageLightbox', () => {
  it('opens the blurred preview when clicking a thumbnail', () => {
    render(<ImageLightbox src={SAMPLE_SRC} alt="screenshot.png" />);
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge screenshot.png' }));
    expect(document.querySelector('.image-lightbox-stage')).toBeInTheDocument();
    expect(screen.getAllByAltText('screenshot.png')).toHaveLength(2);
    expect(screen.getByText('screenshot.png')).toBeInTheDocument();
  });

  it('supports editing tools, fill/border popovers, highlighter, undo/redo, crop dropdown, and escape handling', async () => {
    const onClose = vi.fn();
    render(
      <ImagePreviewDialog
        open
        src={SAMPLE_SRC}
        alt="annotate.png"
        onSaveEdit={vi.fn()}
        onClose={onClose}
      />,
    );

    // Enter edit mode from preview view.
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    expect(await screen.findByRole('button', { name: 'Pencil' })).toHaveAttribute('aria-pressed', 'true');
    const shell = document.querySelector('.image-editor-shell')!;
    expect(shell).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Highlight' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Line' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Arrow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Square' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Circle' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crop' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    // Draw pencil stroke, then switch to highlighter with a different color.
    drawOnFrame(140, 140, 320, 260);
    expect(shell).toHaveAttribute('data-shape-count', '1');

    fireEvent.click(screen.getByRole('button', { name: 'Highlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Highlight Green' }));
    drawOnFrame(160, 200, 420, 200);
    expect(shell).toHaveAttribute('data-shape-count', '2');
    const highlightPath = document.querySelectorAll('.image-editor-svg-layer path')[1];
    expect(highlightPath).toHaveAttribute('stroke', '#4ade80');

    // Line & arrow tools.
    fireEvent.click(screen.getByRole('button', { name: 'Line' }));
    drawOnFrame(150, 160, 300, 160);
    expect(shell).toHaveAttribute('data-shape-count', '3');

    fireEvent.click(screen.getByRole('button', { name: 'Arrow' }));
    drawOnFrame(200, 200, 460, 320);
    expect(shell).toHaveAttribute('data-shape-count', '4');
    expect(document.querySelectorAll('.image-editor-svg-layer polygon')).toHaveLength(1);

    // Square with border and fill colors, plus invisible-shape guard.
    fireEvent.click(screen.getByRole('button', { name: 'Square' }));
    fireEvent.click(screen.getByRole('button', { name: 'Border color' }));
    fireEvent.click(screen.getByRole('button', { name: 'Border Blue' }));
    fireEvent.click(screen.getByRole('button', { name: 'No border' }));
    // Turning off border when fill is off automatically enables fill.
    expect(screen.getByRole('toolbar', { name: 'Square style options' })).toHaveAttribute('data-fill-enabled', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Fill color' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill Amber' }));
    fireEvent.click(screen.getByRole('button', { name: 'Solid' }));
    drawOnFrame(180, 180, 360, 360);
    expect(shell).toHaveAttribute('data-shape-count', '5');
    const rect = document.querySelector('.image-editor-svg-layer rect')!;
    expect(rect).toHaveAttribute('fill', '#f59e0b');
    expect(rect).toHaveAttribute('fill-opacity', '1');
    expect(rect).toHaveAttribute('stroke', 'none');

    // Circle with both border and fill.
    fireEvent.click(screen.getByRole('button', { name: 'Circle' }));
    fireEvent.click(screen.getByRole('button', { name: 'Border color' }));
    fireEvent.click(screen.getByRole('button', { name: 'Border Violet' }));
    drawOnFrame(220, 220, 380, 340);
    expect(shell).toHaveAttribute('data-shape-count', '6');
    expect(document.querySelector('.image-editor-svg-layer ellipse')).toHaveAttribute('stroke', '#7c3aed');

    // Undo and redo via buttons and keyboard shortcuts.
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(shell).toHaveAttribute('data-shape-count', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(shell).toHaveAttribute('data-shape-count', '6');
    fireEvent.keyDown(shell, { key: 'z', ctrlKey: true });
    expect(shell).toHaveAttribute('data-shape-count', '5');
    fireEvent.keyDown(shell, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(shell).toHaveAttribute('data-shape-count', '6');

    // Crop dropdown preset -> apply crop -> reset crop.
    fireEvent.click(screen.getByRole('button', { name: 'Crop' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '1:1' }));
    expect(shell).toHaveAttribute('data-crop-active', 'true');
    expect(document.querySelector('.image-editor-crop-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
    expect(shell).toHaveAttribute('data-crop-active', 'false');

    // Open Restore menu, press Escape to close only the menu (stays in edit mode).
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(screen.getByRole('menu', { name: 'Restore options' })).toBeInTheDocument();
    fireEvent.keyDown(shell, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Restore options' })).not.toBeInTheDocument();
    expect(document.querySelector('.image-editor-shell')).toBeInTheDocument();

    // Clear all edits inside Restore menu, then undo the clear!
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Clear all edits/i }));
    expect(shell).toHaveAttribute('data-shape-count', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(shell).toHaveAttribute('data-shape-count', '6');

    // Escape exits edit mode back to view mode without closing the lightbox.
    fireEvent.keyDown(shell, { key: 'Escape' });
    expect(document.querySelector('.image-editor-shell')).toBeNull();
    expect(document.querySelector('.image-lightbox-stage')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows Edited badge and Restore previous/original actions for previously edited images', () => {
    const onRestoreVersion = vi.fn();
    const editHistory: ImageEditHistory = {
      originalImageUrl: SAMPLE_SRC,
      originalSize: 100,
      savedState: {
        crop: { ...FULL_CROP },
        shapes: [],
      },
      savedHistory: [{ imageUrl: SAMPLE_SRC, size: 100 }],
    };

    render(
      <ImagePreviewDialog
        open
        src={EDITED_SRC}
        alt="edited.png"
        editHistory={editHistory}
        onSaveEdit={vi.fn()}
        onRestoreVersion={onRestoreVersion}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('Edited')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore image' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore previous image' }));
    expect(onRestoreVersion).toHaveBeenCalledWith('previous');

    fireEvent.click(screen.getByRole('button', { name: 'Restore image' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore original image' }));
    expect(onRestoreVersion).toHaveBeenCalledWith('original');
  });

  it('labels save button as Attach to reply inside ImageLightboxAttachContext', async () => {
    const attachFn = vi.fn();
    render(
      <ImageLightboxAttachContext.Provider value={attachFn}>
        <ImagePreviewDialog open src={SAMPLE_SRC} alt="sent.png" onClose={vi.fn()} />
      </ImageLightboxAttachContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    expect(await screen.findByRole('button', { name: 'Attach to reply' })).toBeInTheDocument();
  });
});
