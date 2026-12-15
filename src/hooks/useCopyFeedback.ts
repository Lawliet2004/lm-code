import { useEffect, useRef, useState } from 'react';

/** A click reports exactly which action succeeded, even if the clipboard rejects a later write. */
export function useCopyFeedback() {
  const [copied, setCopied] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => { request.current++; clearTimeout(timer.current); }, []);

  async function copyText(target: string, text: string) {
    const id = ++request.current;
    clearTimeout(timer.current);
    setCopied(undefined);
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(text);
      if (id !== request.current) return;
      setCopied(target);
      timer.current = setTimeout(() => setCopied(undefined), 2000);
    } catch {
      if (id === request.current) setCopyError(true);
    }
  }
  return { copied, copyError, copyText };
}
