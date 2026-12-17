import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { KnowledgeWorkspace } from './KnowledgeWorkspace';

it('reopens saved activities and continues in chat without switching modes', async () => {
  localStorage.clear();
  const user = userEvent.setup();
  const start = vi.fn();
  const sourceText = JSON.stringify({ title: 'Limits', id: 'limits', questions: [
    { id: 'q1', type: 'mcq', prompt: 'What is the limit of x as x approaches 1?', options: ['0','1'], answer: 1 },
  ] });
  localStorage.setItem('locallm:kw:saved-artifacts', JSON.stringify([
    { id: 'saved', title: 'Limits', kind: 'quiz', sourceText, updatedAt: 1 },
  ]));
  render(<KnowledgeWorkspace onStartInChat={start} />);
  expect(screen.queryByRole('tab', { name: /Templates/ })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Open' }));
  await user.click(await screen.findByText('1'));
  await user.click(screen.getByRole('button', { name: 'Check answers' }));
  await user.click(screen.getByRole('button', { name: 'Continue in chat' }));
  expect(start).toHaveBeenCalledWith(expect.stringContaining(sourceText));
  expect(localStorage.getItem('locallm:work-mode')).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Progress/ }));
  expect(await screen.findByText(/Avg score 100%/)).toBeVisible();
});
