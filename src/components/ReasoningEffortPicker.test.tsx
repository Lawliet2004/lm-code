import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReasoningEffortPicker } from './ReasoningEffortPicker';
import type { HarnessReasoningEffort } from '../lib/types';

const EFFORTS: HarnessReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

describe('ReasoningEffortPicker', () => {
  it('opens a custom listbox popover and selects a new reasoning effort', () => {
    const onChange = vi.fn();
    render(
      <ReasoningEffortPicker
        efforts={EFFORTS}
        value="high"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Reasoning effort: High' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox', { name: 'Reasoning effort' })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const listbox = screen.getByRole('listbox', { name: 'Reasoning effort' });
    expect(listbox).toBeInTheDocument();

    const highOption = screen.getByRole('option', { name: /^High/ });
    expect(highOption).toHaveAttribute('aria-selected', 'true');

    const xhighOption = screen.getByRole('option', { name: /Extra High/ });
    fireEvent.click(xhighOption);

    expect(onChange).toHaveBeenCalledWith('xhigh');
    expect(screen.queryByRole('listbox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('supports keyboard navigation, Escape dismissal, and outside pointer dismissal', () => {
    const onChange = vi.fn();
    render(
      <ReasoningEffortPicker
        efforts={EFFORTS}
        value="medium"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Reasoning effort: Medium' });
    fireEvent.click(trigger);

    const mediumOption = screen.getByRole('option', { name: /Medium/ });
    const highOption = screen.getByRole('option', { name: /^High/ });
    expect(mediumOption).toHaveFocus();

    fireEvent.keyDown(mediumOption, { key: 'ArrowDown' });
    expect(highOption).toHaveFocus();

    fireEvent.keyDown(highOption, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: 'Reasoning effort' })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
  });

  it('does not open when disabled', () => {
    render(
      <ReasoningEffortPicker
        efforts={EFFORTS}
        value="high"
        disabled
        onChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Reasoning effort: High' });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
  });
});
