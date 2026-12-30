import { expect, it } from 'vitest';
import { agentPlan, isPlanStateTool, planSteps } from './planSteps';
import type { SessionEvent } from './types';

const event = (eventType: string, payload: unknown = {}) => ({ eventType, payload } as SessionEvent);
const steps = (...states: string[]) => ({ name: 'Run update_steps', arguments: { acpKind: 'other', steps: states.map((status, index) => ({ title: `Step ${index + 1}`, status })) } });

it('reads the checklist of every agent', () => {
  const plan = [{ text: 'Find it', status: 'completed', updatedAt: 0 }, { text: 'Fix it', status: 'in_progress', updatedAt: 0 }];
  expect(planSteps('Run update_steps', { acpKind: 'other', steps: [{ title: 'Find it', status: 'completed' }, { title: 'Fix it', status: 'in_progress' }] })).toEqual(plan);
  expect(planSteps('TodoWrite', { todos: [{ content: 'Find it', status: 'completed', activeForm: 'Finding it' }, { content: 'Fix it', status: 'in_progress' }] })).toEqual(plan);
  expect(planSteps('update_plan', { plan: [{ step: 'Find it', status: 'completed' }, { step: 'Fix it', status: 'inProgress' }] })).toEqual(plan);
  // A step that will not happen must not keep the plan open.
  expect(planSteps('TodoWrite', { todos: [{ content: 'Find it', status: 'completed' }, { content: 'Ask', status: 'cancelled' }] })).toHaveLength(1);
  expect(planSteps('read_file', { steps: [] })).toBeUndefined();
  expect(planSteps('TodoWrite', {})).toBeUndefined();
});

it('gives plan updates no row', () => {
  expect(isPlanStateTool('Run update_steps', { acpKind: 'other', steps: [] })).toBe(true);
  expect(['TodoWrite', 'todo_write', 'goal_set'].every(name => isPlanStateTool(name))).toBe(true);
  expect(isPlanStateTool('plan_submit')).toBe(false);
  expect(isPlanStateTool('toString')).toBe(false);
});

it('follows the newest turn while it runs', () => {
  const first = [event('turn_start'), event('tool_call', steps('in_progress')), event('tool_call', steps('completed'))];
  expect(agentPlan(first)).toMatchObject([{ status: 'completed' }]);
  // Nobody is working through it any more.
  expect(agentPlan([...first, event('turn_end')])).toBeUndefined();
  expect(agentPlan([...first, event('turn_end'), event('turn_start')])).toBeUndefined();
  expect(agentPlan([...first, event('turn_end'), event('turn_start'), event('tool_call', steps('pending', 'pending'))])).toHaveLength(2);
});
