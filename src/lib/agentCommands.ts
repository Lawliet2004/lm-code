import type { AgentCommand } from './types';

/** How well a command answers what was typed after the trigger. Lower is better. */
function rank(command: AgentCommand, query: string): number {
  const name = command.name.toLowerCase();
  if (name.startsWith(query)) return 0;
  if (command.aliases?.some(alias => alias.toLowerCase().startsWith(query))) return 1;
  // "review" finds "code-review" and "plugin:review".
  if (name.split(/[-:_./]/).some(part => part.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  // One or two letters are in nearly every description.
  if (query.length > 2 && command.description.toLowerCase().includes(query)) return 4;
  return -1;
}

/** An agent's commands for what was typed, best matches first, otherwise in the agent's order. */
export function matchAgentCommands(commands: readonly AgentCommand[], query: string): AgentCommand[] {
  const wanted = query.toLowerCase();
  return commands
    .map(command => ({ command, rank: rank(command, wanted) }))
    .filter(entry => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.command);
}
