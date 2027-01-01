import { expect, it } from 'vitest';
import { takesCorrections } from '../lib/agentModes';
import { handoffText } from './ConversationTurn';

it('says which messages went to an agent that joined later', () => {
  expect(handoffText({ agent: 'Codex', messages: 1, included: 1 })).toBe('Codex had not seen 1 earlier message. It went along.');
  expect(handoffText({ agent: 'Codex', messages: 4, included: 4 })).toBe('Codex had not seen 4 earlier messages. They went along.');
  expect(handoffText({ agent: 'Codex', messages: 90, included: 12 })).toBe('Codex had not seen 90 earlier messages. The 12 that fit went along.');
});

it('offers live corrections only where a running turn reads them', () => {
  expect(takesCorrections(false)).toBe(true);
  expect(['codex', 'claude-code'].every(driver => takesCorrections(true, driver))).toBe(true);
  expect(['antigravity', 'grok', undefined].some(driver => takesCorrections(true, driver))).toBe(false);
});
