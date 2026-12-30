import type { SessionEvent, TodoItem } from './types';
import { resolvedCall } from './toolWords';

/** The checklists agents keep for themselves: the tool, and the list it sends. */
const CHECKLISTS = new Map([['TodoWrite', 'todos'], ['todowrite', 'todos'], ['update_steps', 'steps'], ['update_plan', 'plan']]);
const NATIVE = ['todo_write', 'todo_add', 'todo_update', 'goal_set', 'goal_clear'];

/** Tools that only keep the plan. It has a card of its own, so they get no row. */
export function isPlanStateTool(name: string, args?: Record<string, unknown>): boolean {
  const tool = resolvedCall(name, args).name;
  return NATIVE.includes(tool) || CHECKLISTS.has(tool);
}

const DONE = /^(?:completed|complete|done)$/;
const NOW = /^(?:in_progress|inProgress|running|active)$/;
const DROPPED = /^(?:skipped|cancelled|canceled)$/;

/** The plan as one update leaves it, or nothing when the call is not one. */
export function planSteps(name: string, args?: Record<string, unknown>): TodoItem[] | undefined {
  const call = resolvedCall(name, args);
  const list = (call.args as Record<string, unknown> | undefined)?.[CHECKLISTS.get(call.name) ?? ''];
  if (!Array.isArray(list)) return;
  return list.flatMap((entry: Record<string, unknown> | null) => {
    const text = [entry?.title, entry?.content, entry?.step, entry?.text].find((value): value is string => typeof value === 'string' && value.trim() !== '');
    const status = String(entry?.status ?? '');
    return text && !DROPPED.test(status) ? [{ text, status: DONE.test(status) ? 'completed' : NOW.test(status) ? 'in_progress' : 'pending', updatedAt: 0 }] : [];
  });
}

/** What a connected agent last said about its plan, while it is still at work. */
export function agentPlan(events: SessionEvent[]): TodoItem[] | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const { eventType, payload } = events[index];
    if (eventType === 'turn_start' || eventType === 'turn_end') return;
    if (eventType !== 'tool_call') continue;
    const call = payload as { name?: unknown; arguments?: Record<string, unknown> };
    const steps = planSteps(String(call.name ?? ''), call.arguments);
    if (steps) return steps;
  }
}
