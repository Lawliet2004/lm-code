import { describe, expect, it } from 'vitest';
import {
  availableToConnectedAgents,
  KNOWLEDGE_SLASH_COMMANDS,
  matchSlashCommands,
  parseLeadingSlashCommand,
  stripLeadingSketchCommand,
} from './slashCommands';

describe('slashCommands', () => {
  it('offers connected agents only what LM Code itself handles', () => {
    const offered = KNOWLEDGE_SLASH_COMMANDS.filter(availableToConnectedAgents).map(c => c.command);
    expect(offered).toEqual(expect.arrayContaining(['/plan', '/diagram', '/chart']));
    for (const own of ['/review', '/goal', '/compact', '/catchup']) expect(offered).not.toContain(own);
  });

  it('includes all harness workflow, design, session, and visual commands', () => {
    const names = KNOWLEDGE_SLASH_COMMANDS.map((c) => c.command);
    for (const expected of [
      '/goal',
      '/plan',
      '/review',
      '/catchup',
      '/graphify',
      '/ponytail',
      '/impeccable',
      '/sketch',
      '/compact',
      '/diagram',
      '/chart',
      '/flow',
      '/mindmap',
      '/quiz',
      '/flashcards',
      '/visual',
      '/plot',
      '/simulate',
      '/summary',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('matches commands case-insensitively and resolves multi-word aliases', () => {
    expect(matchSlashCommands('/Graphify').map((c) => c.command)).toEqual(['/graphify']);
    expect(matchSlashCommands('/goal').map((c) => c.command)).toEqual(['/goal']);
    expect(matchSlashCommands('/ponytail').map((c) => c.command)).toEqual(['/ponytail']);
    expect(matchSlashCommands('/catch up').map((c) => c.command)).toEqual(['/catchup']);
    expect(matchSlashCommands('/catch-up').map((c) => c.command)).toEqual(['/catchup']);
    expect(matchSlashCommands('/plan mode').map((c) => c.command)).toEqual(['/plan']);
    expect(matchSlashCommands('/code review').map((c) => c.command)).toEqual(['/review']);
    expect(matchSlashCommands('/code-review').map((c) => c.command)).toEqual(['/review']);
    expect(matchSlashCommands('/impeccable').map((c) => c.command)).toEqual(['/impeccable']);
    expect(matchSlashCommands('/sketch').map((c) => c.command)).toEqual(['/sketch']);
  });

  it('keeps normal command arguments from reopening the popover', () => {
    expect(matchSlashCommands('/diagram How TCP works')).toEqual([]);
    expect(matchSlashCommands('/review src/auth.ts')).toEqual([]);
    expect(matchSlashCommands('/plan build login flow')).toEqual([]);
    expect(matchSlashCommands('/ponytail fix typo')).toEqual([]);
    expect(matchSlashCommands('/impeccable polish Sidebar')).toEqual([]);
    expect(matchSlashCommands('plain text')).toEqual([]);
  });

  it('parses leading slash commands and aliases with trailing args', () => {
    expect(parseLeadingSlashCommand('/plan')?.command.command).toBe('/plan');
    expect(parseLeadingSlashCommand('/plan')?.rest).toBe('');
    expect(parseLeadingSlashCommand('/plan mode Build auth')).toEqual({
      command: expect.objectContaining({ command: '/plan' }),
      rest: 'Build auth',
    });
    expect(parseLeadingSlashCommand('/code review src/app.ts')).toEqual({
      command: expect.objectContaining({ command: '/review' }),
      rest: 'src/app.ts',
    });
    expect(parseLeadingSlashCommand('/sketch Draw this header')).toEqual({
      command: expect.objectContaining({ command: '/sketch' }),
      rest: 'Draw this header',
    });
    expect(parseLeadingSlashCommand('not a command')).toBeNull();
  });

  it('strips leading /sketch prefix while preserving caption text', () => {
    expect(stripLeadingSketchCommand('/sketch')).toBe('');
    expect(stripLeadingSketchCommand('/sketch Build this layout')).toBe('Build this layout');
    expect(stripLeadingSketchCommand('Keep my text')).toBe('Keep my text');
  });
});
