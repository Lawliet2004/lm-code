import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { api, errorMessage } from '../lib/api';
import type { Message } from '../lib/types';

export async function initialTranscript(id: string, revealHit?: string) {
  if (api.transcriptPage) return api.transcriptPage(id, undefined, revealHit);
  return { messages: await api.messages(id), hasMore: false, hasNewer: false, firstPrompt: null };
}

// Keep previously opened pages and replace the overlapping tail with persisted
// rows. A rewritten history with no common boundary needs a full read.
export async function refreshTranscript(id: string, previous?: Message[]) {
  if (previous?.length) {
    const page = await api.transcriptPage(id);
    if (!page.hasMore) return page.messages;
    const overlap = previous.findIndex((row) => row.id === page.messages[0]?.id);
    if (overlap >= 0) return [...previous.slice(0, overlap), ...page.messages];
  }
  return api.messages(id);
}

export function useTranscriptPages(
  messages: Message[],
  setMessages: Dispatch<SetStateAction<Message[]>>,
  selection: RefObject<number>,
  setError: (message: string) => void,
) {
  const [cursor, setCursor] = useState<{ id: string; before: string; firstPrompt: string | null }>();
  const [forward, setForward] = useState<{ id: string; after: string }>();
  const [pending, setPending] = useState(false);
  const current =
    cursor && cursor.id === messages[0]?.conversationId && cursor.before === messages[0]?.id
      ? cursor
      : undefined;

  const currentRef = useRef(current);
  currentRef.current = current;
  const forwardRef = useRef(forward);
  forwardRef.current = forward;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const setErrorRef = useRef(setError);
  setErrorRef.current = setError;

  const remember = useCallback((rows: Message[], more: boolean, firstPrompt: string | null, newer?: boolean) => {
    if (newer !== undefined) setPending(false);
    if (newer !== undefined)
      setForward(
        newer && rows.length ? { id: rows[0].conversationId, after: rows[rows.length - 1].id } : undefined,
      );
    setCursor(
      more && rows.length ? { id: rows[0].conversationId, before: rows[0].id, firstPrompt } : undefined,
    );
  }, []);

  const loadEarlier = useCallback(async () => {
    const target = currentRef.current;
    if (!target || pendingRef.current) return;
    const version = selection.current;
    pendingRef.current = true;
    setPending(true);
    try {
      const page = await api.transcriptPage(target.id, target.before);
      if (version !== selection.current) return;
      setMessages((rows) => (rows[0]?.id === target.before ? [...page.messages, ...rows] : rows));
      remember(page.messages, page.hasMore, target.firstPrompt);
    } catch (e) {
      if (version === selection.current) setErrorRef.current(errorMessage(e));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [selection, setMessages, remember]);

  const loadNewer = useCallback(async () => {
    const target = forwardRef.current;
    if (!target || pendingRef.current) return;
    const version = selection.current;
    pendingRef.current = true;
    setPending(true);
    try {
      const page = await api.transcriptPage(target.id, undefined, undefined, target.after);
      if (selection.current !== version) return;
      setMessages((rows) =>
        rows[rows.length - 1]?.id === target.after ? [...rows, ...page.messages] : rows,
      );
      setForward(
        page.hasNewer && page.messages.length
          ? { id: target.id, after: page.messages[page.messages.length - 1].id }
          : undefined,
      );
    } catch (e) {
      if (selection.current === version) setErrorRef.current(errorMessage(e));
    } finally {
      pendingRef.current = false;
      if (selection.current === version) setPending(false);
    }
  }, [selection, setMessages]);

  const rowsRef = useRef(messages);
  rowsRef.current = messages;
  /** Replace the loaded page: the newest one, or the one around a message. */
  const open = useCallback(async (around?: string): Promise<Message[] | undefined> => {
    const id = rowsRef.current[0]?.conversationId;
    if (!id || pendingRef.current) return;
    const version = selection.current;
    pendingRef.current = true;
    setPending(true);
    try {
      const page = await api.transcriptPage(id, undefined, around);
      if (selection.current !== version) return;
      setMessages(page.messages);
      remember(page.messages, page.hasMore, page.firstPrompt, !!page.hasNewer);
      return page.messages;
    } catch (e) {
      if (selection.current === version) setErrorRef.current(errorMessage(e));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [selection, setMessages, remember]);

  const last = messages[messages.length - 1];
  return {
    remember,
    open,
    pending,
    loadNewer:
      forward && last?.id === forward.after && last.conversationId === forward.id ? loadNewer : undefined,
    firstPrompt: current?.firstPrompt,
    loadEarlier: current ? loadEarlier : undefined,
  };
}
