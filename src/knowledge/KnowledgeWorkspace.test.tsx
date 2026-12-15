import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeWorkspace } from './KnowledgeWorkspace';
import { STUDY_TOOLS } from './templates/study';
import { parseKnowledgeFence } from './artifacts/parser';
import { SMART_TEMPLATES } from './templates/catalog';

describe('KnowledgeWorkspace & Work Mode Settings', () => {
  it('switches work modes, selects domain profiles, and exposes all required HR templates', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const onStartInChat = vi.fn();

    render(<KnowledgeWorkspace conversationId="c1" onStartInChat={onStartInChat} />);

    // Default mode is Software Engineering; toggle to Knowledge Work
    const sweBtn = screen.getByRole('button', { name: /Software Engineering/i });
    const kwBtn = screen.getByRole('button', { name: /Knowledge Work/i });
    expect(sweBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(kwBtn);
    expect(kwBtn).toHaveAttribute('aria-pressed', 'true');

    // Select Human Resources domain profile
    const hrProfile = screen.getByRole('button', { name: /Human Resources \(HR\)/i });
    await user.click(hrProfile);
    expect(hrProfile).toHaveAttribute('aria-pressed', 'true');

    // Switch to Templates tab and filter HR
    await user.click(screen.getByRole('tab', { name: /Templates/i }));
    await user.click(screen.getByRole('button', { name: 'HR' }));

    for (const requiredHr of [
      'Job Description',
      'Interview Question Bank',
      'Candidate Assessment Scorecard',
      '30-60-90 Day Onboarding Plan',
      'Training & Skills Matrix',
      'Performance Review Template',
    ]) {
      expect(screen.getByText(requiredHr)).toBeInTheDocument();
    }

    // Launch template in chat
    const fillButtons = screen.getAllByRole('button', { name: /Fill with AI/i });
    await user.click(fillButtons[0]);
    expect(onStartInChat).toHaveBeenCalledWith(expect.stringContaining('/template'));
  });

  it('ships comprehensive templates across all categories', () => {
    const categories = new Set(SMART_TEMPLATES.map((t) => t.category));
    expect(categories).toEqual(
      new Set(['HR', 'Research', 'Education', 'Business', 'Productivity', 'Documentation']),
    );
    expect(SMART_TEMPLATES.length).toBeGreaterThanOrEqual(30);
  });
});

describe('Study and research activities', () => {
  it('launches the selected format with the topic and enables learning mode first', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const start = vi.fn();
    render(<KnowledgeWorkspace onStartInChat={start} />);
    await user.click(screen.getByRole('button', { name: 'Data flow' }));
    await user.type(screen.getByLabelText('What are you studying?'), 'library loans');
    await user.click(screen.getByRole('button', { name: 'Draft in chat' }));
    expect(start).toHaveBeenCalledWith(expect.stringMatching(/^\/flow .*library loans.*locallm-flow/));
    expect(JSON.parse(localStorage.getItem('locallm:work-mode')!)).toMatchObject({
      effectiveMode: 'knowledge_work',
      effectiveProfile: 'research_learning',
    });
  });

  it('scores an example, opens it from Saved and counts only completed quizzes', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    render(<KnowledgeWorkspace onStartInChat={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Try example' }));
    await user.click(await screen.findByText('Condensation', {}, { timeout: 5000 }));
    await user.click(screen.getByRole('button', { name: 'False' }));
    await user.click(screen.getByRole('button', { name: 'Check answers' }));
    await user.click(screen.getByRole('button', { name: 'Save to Knowledge Work workspace' }));
    await user.click(screen.getByRole('tab', { name: /Saved/ }));
    await user.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText(/Score: 1 \/ 2/)).toBeVisible();
    await user.click(screen.getByRole('tab', { name: /Progress/ }));
    expect(await screen.findByText(/Avg score 50%/)).toBeVisible();
  });

  it('retains a filled field when reopening the template and drafting in chat', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const start = vi.fn();
    render(<KnowledgeWorkspace onStartInChat={start} />);
    await user.click(screen.getByRole('tab', { name: /Templates/ }));
    await user.type(screen.getByLabelText('Search templates'), 'Lecture Notes');
    await user.click(screen.getByRole('button', { name: 'Preview & edit' }));
    await user.type(await screen.findByLabelText('Main Ideas'), 'Photosynthesis');
    await user.click(screen.getByRole('button', { name: 'Close preview' }));
    await user.click(screen.getByRole('button', { name: 'Preview & edit' }));
    expect(await screen.findByLabelText('Main Ideas')).toHaveValue('Photosynthesis');
    await user.click(screen.getByRole('button', { name: 'Fill with AI in chat' }));
    expect(start).toHaveBeenCalledWith(
      expect.stringMatching(/^\/template .*Lecture Notes[\s\S]*Photosynthesis/),
    );
  });
});

it.each(STUDY_TOOLS)('parses the $label example with the chat parser', ({ language, example }) => {
  expect(parseKnowledgeFence(language, example).ok).toBe(true);
});
