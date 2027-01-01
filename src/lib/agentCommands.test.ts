import { expect, it } from 'vitest';
import { matchAgentCommands } from './agentCommands';
import type { AgentCommand } from './types';

const command = (name: string, description = '', aliases?: string[]): AgentCommand =>
  ({ name, invocation: `/${name}`, description, kind: 'command', aliases });
const list = [command('goal', 'Review until done'), command('tools:review'), command('code-review', '', ['cr']), command('preview'), command('review'), command('init')];
const names = (query: string) => matchAgentCommands(list, query).map(item => item.name);

it('puts names before parts, aliases and descriptions', () => {
  expect(names('review')).toEqual(['review', 'tools:review', 'code-review', 'preview', 'goal']);
  expect(names('CR')).toEqual(['code-review']);
  expect(names('zzz')).toEqual([]);
});

it('keeps the order of the agent while nothing is typed, and ignores descriptions for a letter or two', () => {
  expect(names('')).toEqual(list.map(item => item.name));
  expect(names('un')).toEqual([]);
});
