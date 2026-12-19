import type { Attachment } from './attachments';

export type DropZone = 'chat' | 'sidebar' | 'sidechat';

export type DropTargetHandler = (payload: {
  attachments: Attachment[];
  errors: string[];
}) => void;

const targetHandlers = new WeakMap<HTMLElement, DropTargetHandler>();

export function registerDropTarget(element: HTMLElement, handler: DropTargetHandler): () => void {
  targetHandlers.set(element, handler);
  return () => {
    if (targetHandlers.get(element) === handler) {
      targetHandlers.delete(element);
    }
  };
}

export function deliverToDropTarget(
  element: HTMLElement | null | undefined,
  payload: { attachments: Attachment[]; errors: string[] },
): boolean {
  if (!element) return false;
  const handler = targetHandlers.get(element);
  if (!handler) return false;
  handler(payload);
  return true;
}
