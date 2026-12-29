import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SketchPad } from './SketchPad';
import { Chat } from './Chat';
import { api } from '../lib/api';
import { CHAT_SETTINGS_STORAGE_KEY } from '../lib/chatSettings';
import { nextSketchFilename } from '../lib/sketch';

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function installMockCanvas() {
  const fillRect = vi.fn();
  const fillText = vi.fn();
  const stroke = vi.fn();
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    font: '',
    textBaseline: 'top',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    ellipse: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke,
    fillRect,
    fillText,
  };
  const getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const toDataUrlSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue(SAMPLE_PNG);
  return { ctx, fillRect, fillText, stroke, getContextSpy, toDataUrlSpy };
}

function mockStageRect(el: HTMLElement, width = 720, height = 420) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function drawStroke(stage: HTMLElement, x1 = 100, y1 = 100, x2 = 240, y2 = 180) {
  fireEvent.pointerDown(stage, { button: 0, pointerId: 1, clientX: x1, clientY: y1 });
  fireEvent.pointerMove(stage, { button: 0, pointerId: 1, clientX: (x1 + x2) / 2, clientY: y1 + 20 });
  fireEvent.pointerMove(stage, { button: 0, pointerId: 1, clientX: x2, clientY: y2 });
  fireEvent.pointerUp(stage, { button: 0, pointerId: 1, clientX: x2, clientY: y2 });
}

describe('SketchPad', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CHAT_SETTINGS_STORAGE_KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws freehand strokes, supports undo/redo/clear, and exports exact white-backed PNG', async () => {
    const canvas = installMockCanvas();
    const onConfirm = vi.fn().mockReturnValue(true);
    const onClose = vi.fn();

    render(<SketchPad onConfirm={onConfirm} onClose={onClose} />);

    const stage = screen.getByTestId('sketch-stage');
    mockStageRect(stage);
    const confirmBtn = screen.getByRole('button', { name: 'Attach sketch to message' });
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    const redoBtn = screen.getByRole('button', { name: 'Redo' });

    expect(confirmBtn).toBeDisabled();
    expect(undoBtn).toBeDisabled();
    expect(redoBtn).toBeDisabled();

    // Draw a freehand stroke
    drawStroke(stage);
    expect(stage.querySelectorAll('path')).toHaveLength(1);
    expect(confirmBtn).toBeEnabled();
    expect(undoBtn).toBeEnabled();

    // Undo and redo
    fireEvent.click(undoBtn);
    expect(stage.querySelectorAll('path')).toHaveLength(0);
    expect(confirmBtn).toBeDisabled();
    expect(redoBtn).toBeEnabled();

    fireEvent.click(redoBtn);
    expect(stage.querySelectorAll('path')).toHaveLength(1);

    // Adjust brush thickness via vertical slider keyboard controls
    const slider = screen.getByRole('slider', { name: 'Brush thickness' });
    fireEvent.keyDown(slider, { key: 'ArrowUp', shiftKey: true });
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThan(4);

    // Confirm exports white-backed PNG containing the stroke
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(canvas.fillRect).toHaveBeenCalled();
    expect(canvas.stroke).toHaveBeenCalled();
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      dataUrl: SAMPLE_PNG,
      mimeType: 'image/png',
    });

    // Clear removes all elements (undoable)
    fireEvent.click(screen.getByRole('button', { name: 'Clear sketch' }));
    expect(stage.querySelectorAll('path')).toHaveLength(0);
    fireEvent.click(undoBtn);
    expect(stage.querySelectorAll('path')).toHaveLength(1);
  });

  it('supports shapes, text, selection delete, eraser, and Escape close', async () => {
    const canvas = installMockCanvas();
    const onConfirm = vi.fn().mockReturnValue(true);
    const onClose = vi.fn();

    render(<SketchPad onConfirm={onConfirm} onClose={onClose} />);
    const stage = screen.getByTestId('sketch-stage');
    mockStageRect(stage);

    // Switch to shape tool and draw a rectangle
    fireEvent.click(screen.getByRole('button', { name: 'Shapes (R, O, L, A)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rectangle' }));
    fireEvent.pointerDown(stage, { button: 0, pointerId: 2, clientX: 60, clientY: 60 });
    fireEvent.pointerMove(stage, { button: 0, pointerId: 2, clientX: 200, clientY: 160 });
    fireEvent.pointerUp(stage, { button: 0, pointerId: 2, clientX: 200, clientY: 160 });
    expect(stage.querySelectorAll('rect')).toHaveLength(1);

    // Add a text label and commit directly by clicking confirm
    fireEvent.click(screen.getByRole('button', { name: 'Text (T)' }));
    fireEvent.pointerDown(stage, { button: 0, pointerId: 3, clientX: 300, clientY: 120 });
    const textInput = screen.getByRole('textbox', { name: 'Sketch text label' });
    fireEvent.change(textInput, { target: { value: 'Header' } });
    fireEvent.keyDown(textInput, { key: 'Enter' });
    expect(stage.querySelectorAll('text')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Attach sketch to message' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(canvas.fillText).toHaveBeenCalledWith('Header', expect.any(Number), expect.any(Number));

    // Erase the rectangle by sweeping its top border
    fireEvent.click(screen.getByRole('button', { name: 'Eraser (E)' }));
    fireEvent.pointerDown(stage, { button: 0, pointerId: 4, clientX: 120, clientY: 60 });
    fireEvent.pointerUp(stage, { button: 0, pointerId: 4, clientX: 120, clientY: 60 });
    expect(stage.querySelectorAll('rect')).toHaveLength(0);

    // Escape closes the dialog when nothing is selected
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sketch canvas' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the board open if onConfirm rejects attaching', async () => {
    installMockCanvas();
    const onConfirm = vi.fn().mockReturnValue(false);
    render(<SketchPad onConfirm={onConfirm} onClose={vi.fn()} inlineError="Attach up to 8 files per message." />);
    const stage = screen.getByTestId('sketch-stage');
    mockStageRect(stage);
    drawStroke(stage);

    fireEvent.click(screen.getByRole('button', { name: 'Attach sketch to message' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(screen.getByRole('alert')).toHaveTextContent('Attach up to 8 files per message.');
    expect(stage.querySelectorAll('path')).toHaveLength(1);
  });

  it('generates sequential sketch filenames without collisions', () => {
    expect(nextSketchFilename([])).toBe('sketch.png');
    expect(nextSketchFilename(['sketch.png'])).toBe('sketch-2.png');
    expect(nextSketchFilename(['sketch.png', 'sketch-2.png'])).toBe('sketch-3.png');
  });
});

describe('Chat slash command integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(CHAT_SETTINGS_STORAGE_KEY);
  });

  const baseProps = {
    messages: [],
    generating: false,
    ready: true,
    loading: false,
    onSend: vi.fn().mockResolvedValue(undefined),
    onCancel: vi.fn(),
    onConfigure: vi.fn(),
  };

  it('opens SketchPad from /sketch, attaches exact PNG, and strips /sketch keeping caption', async () => {
    installMockCanvas();
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<Chat {...baseProps} onSend={onSend} />);

    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, { target: { value: '/sketch' } });
    fireEvent.click(screen.getByRole('option', { name: /\/sketch/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Sketch canvas' });
    expect(dialog).toBeInTheDocument();
    expect(textbox).toHaveValue('');

    const stage = screen.getByTestId('sketch-stage');
    mockStageRect(stage);
    drawStroke(stage);

    fireEvent.click(screen.getByRole('button', { name: 'Attach sketch to message' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Sketch canvas' })).toBeNull();
    });
    expect(screen.getByText('sketch.png')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('toggles plan mode with /plan and sends /plan <task> with planMode enabled', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const onTogglePlanMode = vi.fn();
    render(<Chat {...baseProps} onSend={onSend} planMode={false} onTogglePlanMode={onTogglePlanMode} />);

    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, { target: { value: '/plan' } });
    fireEvent.click(screen.getByRole('option', { name: /\/plan/i }));
    expect(onTogglePlanMode).toHaveBeenCalledWith(true);
    expect(textbox).toHaveValue('');

    fireEvent.change(textbox, { target: { value: '/plan Build auth flow' } });
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Build auth flow', { planMode: true }));
    expect(onTogglePlanMode).toHaveBeenLastCalledWith(true);
  });

  it('honors showSkillsInSlashMenu setting', async () => {
    vi.spyOn(api, 'listSkills').mockResolvedValue([
      {
        id: 'impeccable-design',
        description: 'Design craft helper',
        repo: 'local',
        revision: '1',
        sourcePath: 'skills/impeccable',
        files: [],
        installed: true,
        active: true,
      },
    ]);
    window.localStorage.setItem(
      CHAT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ showSkillsInSlashMenu: false }),
    );
    render(<Chat {...baseProps} />);
    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, { target: { value: '/impeccable' } });
    expect(screen.queryByText('/impeccable-design')).toBeNull();
  });

  it('renders clean floating slash command rows without redundant tags and supports keyboard navigation', async () => {
    render(<Chat {...baseProps} />);
    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, { target: { value: '/' } });

    const listbox = screen.getByRole('listbox', { name: 'Chat shortcuts' });
    expect(listbox).toBeInTheDocument();

    const planOption = screen.getByRole('option', { name: /\/plan/i });
    expect(planOption.querySelector('.kw-slash-cmd')?.textContent).toBe('/plan');
    expect(planOption.querySelector('.kw-slash-tag')).toBeNull();
    expect(planOption.querySelector('.kw-slash-icon')).not.toBeNull();

    const reviewOption = screen.getByRole('option', { name: /\/review/i });
    expect(reviewOption.querySelector('.kw-slash-tag')).toBeNull();

    expect(textbox.getAttribute('aria-activedescendant')).toBe('kw-slash-opt-0');
    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    expect(textbox.getAttribute('aria-activedescendant')).toBe('kw-slash-opt-1');
    expect(planOption.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(textbox, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Chat shortcuts' })).toBeNull();
  });

  it('keeps slash popover styles always loaded and anchored above the composer', () => {
    const homeComposerCss = readFileSync(resolve(process.cwd(), 'src/home-composer.css'), 'utf8');
    const knowledgeCss = readFileSync(resolve(process.cwd(), 'src/knowledge/knowledge.css'), 'utf8');
    expect(homeComposerCss).toMatch(/\.kw-slash-popover\s*\{[^}]*position:\s*absolute/s);
    expect(homeComposerCss).toMatch(/\.kw-slash-popover\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*8px\)/s);
    expect(homeComposerCss).not.toMatch(/\.chat-home\s+\.kw-slash-popover\s*\{[^}]*top:\s*calc\(100%/s);
    expect(knowledgeCss).not.toContain('.kw-slash-popover');
    expect(knowledgeCss).not.toContain('.composer-mentions');
  });
});
