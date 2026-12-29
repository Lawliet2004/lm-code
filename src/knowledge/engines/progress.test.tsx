import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { FlashcardDeck } from './FlashcardDeck';
import { QuizEngine } from './QuizEngine';

const { read, save } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock('../../lib/api', () => ({ nativeAvailable: true, api: { getLearningProgress: read, saveLearningProgress: save } }));

function deck(id: string) {
  render(<FlashcardDeck conversationId="test" artifact={{ schemaVersion: 1, id, title: id, kind: 'flashcards',
    cards: ['A', 'B', 'C'].map(id => ({ id, front: 'Question ' + id, back: id })) }} />);
}

it('follows the next unmastered card without skipping across first, middle, and last cards', () => {
  read.mockReturnValue(new Promise(() => {}));
  deck('one');
  fireEvent.click(screen.getByText('Study unmastered'));
  // Start at first card A -> mark known -> moves cleanly to B (not C)
  expect(screen.getByText('Question A')).toBeVisible();
  fireEvent.click(screen.getByText('Mark known'));
  expect(screen.getByText('Question B')).toBeVisible();
  // Move to last card C -> mark known -> clamps back to remaining card B
  fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
  expect(screen.getByText('Question C')).toBeVisible();
  fireEvent.click(screen.getByText('Mark known'));
  expect(screen.getByText('Question B')).toBeVisible();
  fireEvent.click(screen.getByText('Mark known'));
  expect(screen.getByText(/3 \/ 3 known/)).toBeVisible();
});

it('keeps middle unmastered card progression in order when removing middle card', () => {
  read.mockReturnValue(new Promise(() => {}));
  deck('middle');
  fireEvent.click(screen.getByText('Study unmastered'));
  fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
  expect(screen.getByText('Question B')).toBeVisible();
  fireEvent.click(screen.getByText('Mark known'));
  expect(screen.getByText('Question C')).toBeVisible();
});

it('preserves a new rating when an earlier read finishes late', async () => {
  let done!: (rows: unknown[]) => void;
  read.mockReturnValue(new Promise(resolve => { done = resolve; }));
  deck('two');
  fireEvent.click(screen.getByText('Mark known'));
  await act(async () => done([{ artifactKey: 'two', kind: 'flashcards', updatedAt: Date.now(), state: { status: {} } }]));
  expect(screen.getByText(/1 \/ 3 known/)).toBeVisible();
});

it('preserves a new quiz answer when an earlier read finishes late', async () => {
  let done!: (rows: unknown[]) => void;
  read.mockReturnValue(new Promise(resolve => { done = resolve; }));
  render(<QuizEngine conversationId="test" artifact={{ schemaVersion: 1, kind: 'quiz', id: 'late-quiz', title: 'Late', difficulty: 'beginner',
    questions: [{ id: 'q1', prompt: 'Sky is blue?', type: 'true_false', answer: true, explanation: 'Yes' }] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'True' }));
  await act(async () => done([{ artifactKey: 'late-quiz', kind: 'quiz', updatedAt: Date.now(), state: { answers: {}, submitted: false } }]));
  expect(screen.getByRole('button', { name: 'True' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Answered 1 of 1')).toBeVisible();
});

it('retries a failed save without changing the answer', async () => {
  read.mockResolvedValue([]);
  save.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce({});
  deck('three');
  fireEvent.click(screen.getByText('Mark known'));
  fireEvent.click(await screen.findByText('Retry'));
  await waitFor(() => expect(save.mock.calls[save.mock.calls.length - 1]?.[0].state.status).toEqual({ A: 'known' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('only offers levels with questions and scores only the selected subset', async () => {
  read.mockReturnValue(new Promise(() => {}));
  save.mockResolvedValue({});
  render(<QuizEngine conversationId="test" artifact={{ schemaVersion: 1, kind: 'quiz', id: 'quiz', title: 'Test', difficulty: 'beginner',
    questions: (['beginner', 'advanced'] as const).map(difficulty => ({
      difficulty, id: difficulty, prompt: difficulty + ' question', type: 'true_false', answer: true, explanation: 'Yes',
    })) }} />);
  expect(screen.queryByRole('option', { name: 'Intermediate' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Filter quiz difficulty'), { target: { value: 'advanced' } });
  expect(screen.queryByText('beginner question')).toBeNull();
  expect(screen.getByText('advanced question')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'True' }));
  fireEvent.click(screen.getByRole('button', { name: 'Check answers' }));
  expect(screen.getByText('Score: 1 / 1 (100%)')).toBeVisible();
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ score: 100, total: 1, mastered: 1 })));
});
