import type { ImageEditHistory, ImageEditSnapshot, ImageEditState } from './imageEditor';

/* What happens to an attached picture around the editor. The editor itself is
 * only loaded when a picture is opened. */

export function cloneEditState(state: ImageEditState): ImageEditState {
  return {
    crop: { ...state.crop },
    shapes: state.shapes.map(shape =>
      shape.kind === 'pencil' || shape.kind === 'highlighter'
        ? { ...shape, points: shape.points.map(pt => ({ ...pt })) }
        : shape.kind === 'line' || shape.kind === 'arrow'
          ? { ...shape, start: { ...shape.start }, end: { ...shape.end } }
          : { ...shape },
    ),
  };
}

export function applyImageEditSave(
  currentImageUrl: string,
  currentSize: number,
  currentHistory: ImageEditHistory | undefined,
  payload: { imageUrl: string; size: number; editState: ImageEditState; baseImageUrl: string; baseSize: number },
): { imageUrl: string; size: number; imageEdit: ImageEditHistory } {
  const originalImageUrl = currentHistory?.originalImageUrl ?? payload.baseImageUrl;
  const originalSize = currentHistory?.originalSize ?? payload.baseSize;
  const prevHistory = currentHistory?.savedHistory ?? [];
  const snapshot: ImageEditSnapshot = {
    imageUrl: currentImageUrl,
    size: currentSize,
    state: currentHistory?.savedState ? cloneEditState(currentHistory.savedState) : undefined,
  };
  return {
    imageUrl: payload.imageUrl,
    size: payload.size,
    imageEdit: {
      originalImageUrl,
      originalSize,
      savedState: cloneEditState(payload.editState),
      savedHistory: [...prevHistory.slice(-11), snapshot],
    },
  };
}

export function restoreImageEditVersion(
  currentHistory: ImageEditHistory | undefined,
  target: 'previous' | 'original',
): { imageUrl: string; size: number; imageEdit?: ImageEditHistory } | null {
  if (!currentHistory) return null;
  if (target === 'original') {
    return {
      imageUrl: currentHistory.originalImageUrl,
      size: currentHistory.originalSize,
      imageEdit: undefined,
    };
  }
  if (currentHistory.savedHistory.length === 0) return null;
  const nextHistory = currentHistory.savedHistory.slice(0, -1);
  const previous = currentHistory.savedHistory[currentHistory.savedHistory.length - 1];
  const isBackToOriginal = previous.imageUrl === currentHistory.originalImageUrl && nextHistory.length === 0;
  return {
    imageUrl: previous.imageUrl,
    size: previous.size,
    imageEdit: isBackToOriginal
      ? undefined
      : {
          originalImageUrl: currentHistory.originalImageUrl,
          originalSize: currentHistory.originalSize,
          savedState: previous.state ? cloneEditState(previous.state) : undefined,
          savedHistory: nextHistory,
        },
  };
}
