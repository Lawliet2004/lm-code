import { createContext } from 'react';
import type { ResponseStreamingMode } from './threadSettings';

/** How answers in this thread appear while they are being written. */
export const Streaming = createContext<ResponseStreamingMode>('token');

const FENCE = /^[ \t>]*(`{3,}|~{3,})/;

/** The part of an unfinished Markdown text whose paragraphs, lists and code blocks are complete. */
export function finishedBlocks(text: string): string {
  let fence = '';
  let end = 0;
  let at = 0;
  let content = false;
  for (const line of text.split('\n')) {
    const next = at + line.length + 1;
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark && next <= text.length) { fence = ''; end = next; content = false; }
    } else if (mark) {
      // What stands above a code block is finished as well.
      if (content) end = at;
      fence = mark;
    } else if (line.trim()) content = true;
    else if (content && next <= text.length) { end = next; content = false; }
    at = next;
  }
  return text.slice(0, end);
}

export function visibleAnswer(text: string, mode: ResponseStreamingMode, live: boolean): string {
  if (!live || mode === 'token') return text;
  return mode === 'complete' ? '' : finishedBlocks(text);
}
