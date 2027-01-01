import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { undoWaits } from '../lib/threadMoves';

type Snapshot = { value: string; start: number; end: number };
const snapshot = (input: HTMLTextAreaElement): Snapshot => ({
  value: input.value, start: input.selectionStart, end: input.selectionEnd,
});

// WebKit can lose native undo entries when React restores a controlled value.
// Keep bounded, per-draft history. Leave clipboard and IME events to the OS.
export function useDraftHistory(owner: string, value: string, change: (value: string) => void) {
  const undo = useRef<Snapshot[]>([]);
  const redo = useRef<Snapshot[]>([]);
  const expected = useRef(value);
  const before = useRef<Snapshot | null>(null);
  const restore = useRef<{ input: HTMLTextAreaElement; entry: Snapshot } | null>(null);
  const group = useRef({ kind: '', end: 0, time: 0 });

  function reset() {
    undo.current = [];
    redo.current = [];
    before.current = restore.current = null;
    expected.current = value;
    group.current.kind = '';
  }
  useLayoutEffect(reset, [owner]);
  useLayoutEffect(() => {
    if (expected.current !== value) reset();
    const pending = restore.current;
    if (pending) pending.input.setSelectionRange(pending.entry.start, pending.entry.end);
    restore.current = null;
  }, [value]);

  function remember(input: HTMLTextAreaElement) {
    before.current = snapshot(input);
  }
  function record(input: HTMLTextAreaElement, kind: string) {
    const previous = before.current;
    const prior = previous?.value === value ? previous : { value, start: value.length, end: value.length };
    const now = Date.now();
    const typing = kind === 'insertText' || kind === 'deleteContentBackward' || kind === 'insertCompositionText';
    if (!typing || group.current.kind !== kind || now - group.current.time > 800 ||
        prior.start !== group.current.end || prior.start !== prior.end) {
      undo.current.push(prior);
      if (undo.current.length > 50) undo.current.shift();
    }
    group.current = { kind, end: input.selectionEnd, time: now };
    redo.current = [];
    expected.current = input.value;
    remember(input);
    change(input.value);
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const input = event.currentTarget;
    remember(input);
    if (event.nativeEvent.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return false;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return false;
    const forward = event.shiftKey || key === 'y';
    // A thread was just moved and nothing was typed since: the shortcut means that.
    if (!forward && undoWaits()) return false;
    const entry = (forward ? redo : undo).current.pop();
    event.preventDefault();
    if (entry) {
      (forward ? undo : redo).current.push(snapshot(input));
      restore.current = { input, entry };
      expected.current = entry.value;
      group.current.kind = '';
      change(entry.value);
    }
    return true;
  }
  return { remember, record, keyDown };
}
