import { useCallback, useSyncExternalStore } from 'react';
import { api, errorMessage, nativeAvailable } from './api';
import { toolRecord } from './toolActivity';
import type { Message } from './types';

export interface ProcessSnapshot {
  id: string; state: string; exitCode?: number | null; durationMs?: number; error?: string | null;
  output: { cursor: number; stream: string; text: string }[]; nextCursor: number; hasMore: boolean; truncated?: boolean;
}
interface ProcessView { snapshot: ProcessSnapshot | null; notice?: string }
const NOTHING: ProcessView = { snapshot: null };
const MAX_OUTPUT = 262_144;
/** A process that prints is read again soon. A silent one is left in peace. */
const BUSY = 200, SILENT = 750;
/** How long the output of a process nobody shows is kept, for a row that is replaced. */
const KEPT = 1_000;

/** One bounded cursor subscription per owned process, shared by everything that
 * shows it. No model calls. */
class OwnedProcess {
  view: ProcessView = NOTHING;
  private listeners = new Set<() => void>();
  private frames: ProcessSnapshot['output'] = [];
  private cursor = 0;
  private incomplete = false;
  private timer?: ReturnType<typeof setTimeout>;
  private reading = 0;

  constructor(private conversationId: string, private id: string, private forget: () => void) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.read();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      this.pause();
      this.timer = setTimeout(this.forget, KEPT);
    };
  };

  read() {
    this.pause();
    void this.poll(this.reading);
  }

  report(notice: string) { this.show({ ...this.view, notice }); }

  private pause() { clearTimeout(this.timer); this.reading++; }

  private show(view: ProcessView) {
    this.view = view;
    this.listeners.forEach(listener => listener());
  }

  private async poll(reading: number) {
    try {
      const page = await api.getOwnedProcess(this.conversationId, this.id, this.cursor);
      if (reading !== this.reading) return;
      this.frames.push(...page.output);
      let size = this.frames.reduce((sum, frame) => sum + frame.text.length, 0);
      while (size > MAX_OUTPUT && this.frames.length > 1) { size -= this.frames.shift()!.text.length; this.incomplete = true; }
      this.cursor = page.nextCursor;
      this.incomplete ||= page.truncated === true;
      this.show({ snapshot: { ...page, output: [...this.frames], truncated: this.incomplete } });
      if (page.state === 'running' || page.hasMore) this.timer = setTimeout(() => void this.poll(reading), page.hasMore ? 0 : page.output.length ? BUSY : SILENT);
    } catch (error) { if (reading === this.reading) this.report(errorMessage(error)); }
  }
}

const processes = new Map<string, OwnedProcess>();
function processOf(conversationId: string, id: string): OwnedProcess {
  const key = `${conversationId}\0${id}`;
  let process = processes.get(key);
  if (!process) { process = new OwnedProcess(conversationId, id, () => processes.delete(key)); processes.set(key, process); }
  return process;
}

const never = () => () => {};
export function useOwnedProcess(conversationId: string, id?: string) {
  const known = Boolean(id && nativeAvailable && api.getOwnedProcess);
  const subscribe = useCallback((listener: () => void) => known ? processOf(conversationId, id!).subscribe(listener) : never(), [conversationId, id, known]);
  const read = useCallback(() => known ? processOf(conversationId, id!).view : NOTHING, [conversationId, id, known]);
  const view = useSyncExternalStore(subscribe, read, () => NOTHING);
  const stop = useCallback(async () => {
    if (!id || !api.stopOwnedProcess) return;
    const process = processOf(conversationId, id);
    try { await api.stopOwnedProcess(conversationId, id); process.read(); }
    catch (error) { process.report(errorMessage(error)); }
  }, [conversationId, id]);
  return { snapshot: view.snapshot?.id === id ? view.snapshot : null, notice: view.notice, stop };
}

const STARTERS = ['process_start', 'shell_run', 'process_poll', 'process_write', 'process_stop', 'check_run', 'check_report', 'verification_run', 'verification_report'];
type Data = Record<string, unknown>;
const record = (value: unknown): Data | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : undefined;

/** The process LM Code runs for a step, and what its result last said about it. */
export function processOfStep(message: Message): { id?: string; data?: Data; own: boolean; running: boolean } {
  const { request, result } = toolRecord(message) as { request?: Data; result?: unknown };
  const outer = record(result), payload = record(outer?.data) ?? outer;
  const data = record(payload?.process) ?? payload;
  const id = STARTERS.includes(String(request?.name)) ? [data?.id, payload?.processId, outer?.processId].find((value): value is string => typeof value === 'string') : undefined;
  const own = record(outer?.metadata) ? record(outer?.metadata)!.family === 'harness' : request?.connector === 'Harness';
  const state = data?.state ?? payload?.processState ?? payload?.processStatus ?? payload?.status;
  return { id, data, own, running: state === 'running' || !state };
}
