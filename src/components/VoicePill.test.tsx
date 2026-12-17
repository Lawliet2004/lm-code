import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PillVisual } from './VoicePill';

describe('PillVisual', () => {
  const basePill = {
    position: 'bottom' as const,
    style: 'transcript' as const,
    size: 'regular' as const,
    surface: 'charcoal' as const,
    waveform: 'bars' as const,
    liveTranscript: true,
  };

  it('renders hands-free follow-up state, live transcript, and triggers stop/cancel callbacks', () => {
    const onStop = vi.fn();
    const onCancel = vi.fn();

    render(
      <PillVisual
        phase="listening"
        action="followUp"
        handsFree
        audioLevel={0.45}
        liveTranscript="Make the button circular instead of rectangular"
        statusLabel="Follow-up · Settings UI"
        detail=""
        pill={basePill}
        onStop={onStop}
        onCancel={onCancel}
      />,
    );

    const hud = screen.getByRole('status');
    expect(hud).toHaveAttribute('data-action', 'followUp');
    expect(hud).toHaveAttribute('data-hands-free', 'true');
    expect(hud).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByText('Follow-up · Settings UI')).toBeInTheDocument();
    expect(screen.getByText('Hands-free')).toBeInTheDocument();
    expect(
      screen.getByText('Make the button circular instead of rectangular'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Finish and send voice prompt' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel voice recording' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders sent confirmation cleanly without waveform controls', () => {
    render(
      <PillVisual
        phase="sent"
        action="newTask"
        handsFree={false}
        audioLevel={0}
        liveTranscript=""
        statusLabel="New · Gemini 4 Hydrogen"
        detail="Sent · Create budget spreadsheet"
        pill={basePill}
      />,
    );

    expect(screen.getByText('Sent · Create budget spreadsheet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel voice recording' })).not.toBeInTheDocument();
  });

  it('minimal style shows only the waveform while recording and keeps the label for screen readers', () => {
    const { container } = render(
      <PillVisual
        phase="listening"
        action="newTask"
        handsFree={false}
        audioLevel={0.3}
        liveTranscript="Hidden in minimal bar"
        statusLabel="New · Gemini 4 Hydrogen"
        detail=""
        pill={{ ...basePill, style: 'minimal', size: 'compact', liveTranscript: false }}
        onCancel={() => {}}
      />,
    );

    const hud = screen.getByRole('status');
    expect(hud).toHaveAttribute('data-style', 'minimal');
    expect(hud).toHaveAttribute('data-expanded', 'false');
    expect(container.querySelector('.voice-pill-badge')).toBeNull();
    expect(screen.queryByText('Hidden in minimal bar')).not.toBeInTheDocument();
    expect(screen.getByText('New · Gemini 4 Hydrogen')).toHaveClass('sr-only');
    expect(screen.getByRole('button', { name: 'Cancel voice recording' })).toBeInTheDocument();
  });

  it('standard style renders the task label without a live transcript strip', () => {
    render(
      <PillVisual
        phase="listening"
        action="newTask"
        handsFree={false}
        audioLevel={0.3}
        liveTranscript="Not shown in standard style"
        statusLabel="New · Gemini 4 Hydrogen"
        detail=""
        pill={{ ...basePill, style: 'standard', liveTranscript: false }}
        onCancel={() => {}}
      />,
    );

    const hud = screen.getByRole('status');
    expect(hud).toHaveAttribute('data-style', 'standard');
    expect(hud).toHaveAttribute('data-expanded', 'false');
    expect(screen.getByText('New · Gemini 4 Hydrogen')).toBeInTheDocument();
    expect(screen.queryByText('Not shown in standard style')).not.toBeInTheDocument();
  });

  it('transcript style shows a listening placeholder before words arrive', () => {
    render(
      <PillVisual
        phase="listening"
        action="newTask"
        handsFree={false}
        audioLevel={0.2}
        liveTranscript=""
        statusLabel="New · Gemini 4 Hydrogen"
        detail=""
        pill={{ ...basePill, style: 'transcript', liveTranscript: true }}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText('Listening…')).toBeInTheDocument();
  });
});
