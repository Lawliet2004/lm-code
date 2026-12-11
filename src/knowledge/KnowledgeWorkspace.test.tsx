import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeWorkspace } from './KnowledgeWorkspace';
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
