import { describe, expect, it } from 'vitest';
import { composeMessage } from './attachments';
import {
  FULL_CROP,
  applyImageEditSave,
  computeArrowGeometry,
  computePresetCrop,
  constrainPoint,
  dataUrlByteLength,
  decimatePoints,
  emptyEditState,
  fitBoxSize,
  isFullCrop,
  moveCropBox,
  resizeCropBox,
  restoreImageEditVersion,
  smoothPathD,
  suggestedEditedName,
} from './imageEditor';

describe('imageEditor geometry and history helpers', () => {
  it('computes centered aspect-ratio crops in normalized coordinates', () => {
    // 1600x800 (2:1) image cropped to 1:1 should take half the width, full height, centered at x=0.25.
    const square = computePresetCrop('1:1', 1600, 800);
    expect(square.w).toBeCloseTo(0.5, 4);
    expect(square.h).toBeCloseTo(1, 4);
    expect(square.x).toBeCloseTo(0.25, 4);
    expect(square.y).toBeCloseTo(0, 4);

    // Original ratio keeps the full frame when starting from FULL_CROP.
    const original = computePresetCrop('original', 1600, 800);
    expect(isFullCrop(original)).toBe(true);

    // 9:16 portrait crop on a landscape 1600x900 image stays within [0,1].
    const portrait = computePresetCrop('9:16', 1600, 900);
    expect(portrait.x).toBeGreaterThanOrEqual(0);
    expect(portrait.y).toBeGreaterThanOrEqual(0);
    expect(portrait.x + portrait.w).toBeLessThanOrEqual(1.0001);
    expect(portrait.y + portrait.h).toBeLessThanOrEqual(1.0001);
    const pxRatio = (portrait.w * 1600) / (portrait.h * 900);
    expect(pxRatio).toBeCloseTo(9 / 16, 3);
  });

  it('clamps crop move and resize operations inside image bounds', () => {
    const moved = moveCropBox({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 0.9, -0.8);
    expect(moved).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });

    const resized = resizeCropBox(
      { x: 0.2, y: 0.2, w: 0.4, h: 0.4 },
      'se',
      0.1,
      0.3,
      1,
      1000,
      1000,
    );
    expect(resized.x).toBeCloseTo(0.2, 4);
    expect(resized.y).toBeCloseTo(0.2, 4);
    expect(resized.w).toBeCloseTo(resized.h, 4);
  });

  it('constrains Shift-dragged arrows to 45° increments and rectangles to squares', () => {
    const snapped = constrainPoint('arrow', { x: 0.2, y: 0.2 }, { x: 0.5, y: 0.22 }, true, 1000, 1000);
    expect(snapped.y).toBeCloseTo(0.2, 3);
    expect(snapped.x).toBeCloseTo(0.5, 2);

    const square = constrainPoint('rect', { x: 0.1, y: 0.1 }, { x: 0.5, y: 0.25 }, true, 1000, 500);
    const widthPx = (square.x - 0.1) * 1000;
    const heightPx = (square.y - 0.1) * 500;
    expect(widthPx).toBeCloseTo(heightPx, 2);
  });

  it('produces smooth SVG paths, arrow geometry, and decimated points', () => {
    const pts = decimatePoints([{ x: 0.1, y: 0.1 }], { x: 0.1005, y: 0.1005 }, 0.01);
    expect(pts).toHaveLength(1);
    const added = decimatePoints(pts, { x: 0.2, y: 0.2 }, 0.01);
    expect(added).toHaveLength(2);

    const path = smoothPathD(
      [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.25 },
        { x: 1, y: 0.5 },
      ],
      100,
      100,
    );
    expect(path).toContain('M 0 0');
    expect(path).toContain('Q 50 25');
    expect(path).toContain('L 100 50');

    const arrow = computeArrowGeometry(0, 0, 100, 0, 4);
    expect(arrow).not.toBeNull();
    expect(arrow!.tip).toEqual({ x: 100, y: 0 });
    expect(arrow!.shaftEnd.x).toBeLessThan(100);
    expect(computeArrowGeometry(10, 10, 10, 10, 4)).toBeNull();
  });

  it('computes fitted dimensions, byte lengths, and edited filenames', () => {
    expect(fitBoxSize(800, 600, 2)).toEqual({ width: 800, height: 400 });
    expect(fitBoxSize(800, 400, 1)).toEqual({ width: 400, height: 400 });
    expect(dataUrlByteLength('data:image/png;base64,AAAA')).toBe(3);
    expect(suggestedEditedName('capture.jpg')).toBe('capture-edited.png');
    expect(suggestedEditedName('capture-edited.png')).toBe('capture-edited.png');
  });

  it('tracks multi-save edit history and restores previous or original snapshots cleanly', () => {
    const origUrl = 'data:image/png;base64,ORIG';
    const v1Url = 'data:image/png;base64,EDIT1';
    const v2Url = 'data:image/png;base64,EDIT2';
    const state1 = {
      crop: { ...FULL_CROP },
      shapes: [{ id: 's1', kind: 'line' as const, start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, strokeColor: '#e5484d', strokeWidth: 4 }],
    };
    const state2 = {
      crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
      shapes: state1.shapes,
    };

    const saved1 = applyImageEditSave(origUrl, 100, undefined, {
      imageUrl: v1Url,
      size: 150,
      editState: state1,
      baseImageUrl: origUrl,
      baseSize: 100,
    });
    expect(saved1.imageEdit.originalImageUrl).toBe(origUrl);
    expect(saved1.imageEdit.savedHistory).toHaveLength(1);

    const saved2 = applyImageEditSave(saved1.imageUrl, saved1.size, saved1.imageEdit, {
      imageUrl: v2Url,
      size: 180,
      editState: state2,
      baseImageUrl: origUrl,
      baseSize: 100,
    });
    expect(saved2.imageEdit.savedHistory).toHaveLength(2);

    const backOne = restoreImageEditVersion(saved2.imageEdit, 'previous');
    expect(backOne?.imageUrl).toBe(v1Url);
    expect(backOne?.size).toBe(150);
    expect(backOne?.imageEdit?.savedState?.shapes).toHaveLength(1);

    const backTwo = restoreImageEditVersion(backOne?.imageEdit, 'previous');
    expect(backTwo?.imageUrl).toBe(origUrl);
    expect(backTwo?.imageEdit).toBeUndefined();

    const backToOrig = restoreImageEditVersion(saved2.imageEdit, 'original');
    expect(backToOrig).toEqual({
      imageUrl: origUrl,
      size: 100,
      imageEdit: undefined,
    });
    expect(restoreImageEditVersion(undefined, 'original')).toBeNull();
    expect(emptyEditState().shapes).toEqual([]);

    const serialized = composeMessage('Check this', [
      {
        id: 'att-1',
        name: 'ui.png',
        size: saved2.size,
        content: '',
        imageUrl: saved2.imageUrl,
        imageEdit: saved2.imageEdit,
      },
    ]);
    const parsed = JSON.parse(serialized);
    expect(parsed.attachments[0].imageUrl).toBe(v2Url);
    expect(parsed.attachments[0].imageEdit).toBeUndefined();
  });
});
