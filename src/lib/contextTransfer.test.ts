import { expect, it } from 'vitest';
import { maskSecrets, handoffDraft } from './contextTransfer';
import type { Message } from './types';

it('masks pasted keys while preserving the surrounding lines', () => {
  expect(maskSecrets('first\nTOKEN=ghp_' + 'x'.repeat(36) + '\nAPI_KEY=abcdefghijk\nlast'))
    .toBe('first\nTOKEN=[redacted]\nAPI_KEY=[redacted]\nlast');
  expect(maskSecrets('API_KEY=$MY_API_KEY')).toBe('API_KEY=$MY_API_KEY');
});

it('bounds handoff history and excludes raw tools, attachments, and reasoning', () => {
  const messages = [{ role: 'user', content: JSON.stringify({kind: 'lmcode-attachments-v1', text: 'First', attachments: [{content:'hidden'}]}) },
    { role:'tool', content:'hidden' }, { role:'assistant', reasoning:'hidden', content:'Visible' },
    { role:'assistant', content:'x'.repeat(9000) }] as Message[];
  const draft = handoffDraft(messages);
  expect(draft).toContain('First');
  expect(draft).toContain('Visible');
  expect(draft).not.toContain('hidden');
  expect(draft.length).toBeLessThan(8000);
});
