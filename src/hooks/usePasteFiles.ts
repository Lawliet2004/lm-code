import { useEffect, useRef, type RefObject } from 'react';
import { nativeAvailable } from '../lib/api';
import { extractClipboardFiles, hasClipboardImageUri } from '../lib/attachments';
import { protectPaste } from '../lib/contextTransfer';

/** Pasting into a thread. Secrets are masked, files are attached, and an image
 * the page never receives is read from the system clipboard. */
export function usePasteFiles({ owner, input, setDraft, onError, attach, attachFromNativeClipboard }: {
  owner: string;
  input: RefObject<HTMLTextAreaElement | null>;
  setDraft: (draft: string) => void;
  onError: (message: string) => void;
  attach: (files: File[]) => Promise<void>;
  attachFromNativeClipboard: () => Promise<void>;
}) {
  const pasteHandled = useRef(false);
  const pasteFallbackTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
  }, [owner]);

  function isOtherEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target === input.current) return false;
    return Boolean(target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]'));
  }

  function handlePaste(event: React.ClipboardEvent) {
    if (isOtherEditableTarget(event.target)) return;
    pasteHandled.current = true;
    if (pasteFallbackTimer.current !== null) {
      window.clearTimeout(pasteFallbackTimer.current);
      pasteFallbackTimer.current = null;
    }
    protectPaste(event, setDraft, onError);
    if (event.defaultPrevented) return;
    const files = extractClipboardFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      void attach(files);
      return;
    }
    const plainText = typeof event.clipboardData?.getData === 'function' ? event.clipboardData.getData('text/plain') : '';
    const uriListHasImage = hasClipboardImageUri(event.clipboardData);
    if (nativeAvailable && (!plainText.trim() || uriListHasImage)) {
      if (uriListHasImage) event.preventDefault();
      void attachFromNativeClipboard();
    }
  }

  function handlePasteShortcut(event: React.KeyboardEvent) {
    if (!nativeAvailable || event.defaultPrevented || event.nativeEvent.isComposing || isOtherEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    const isPaste =
      ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'v') ||
      (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Insert');
    if (!isPaste) return;
    pasteHandled.current = false;
    if (pasteFallbackTimer.current !== null) window.clearTimeout(pasteFallbackTimer.current);
    pasteFallbackTimer.current = window.setTimeout(() => {
      pasteFallbackTimer.current = null;
      if (!pasteHandled.current) {
        pasteHandled.current = true;
        void attachFromNativeClipboard();
      }
    }, 50);
  }

  return { handlePaste, handlePasteShortcut };
}
