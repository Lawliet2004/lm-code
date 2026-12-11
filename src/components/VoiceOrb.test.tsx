import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { VoiceOrb } from './VoiceOrb';

describe('VoiceOrb', () => {
  it('stays hidden when voice state is idle or absent', () => {
    const { container } = render(<VoiceOrb state={null} onToggle={vi.fn()} onStop={vi.fn()} />);
    expect(container.firstChild).toBeNull();

    const { container: idleContainer } = render(
      <VoiceOrb
        state={{
          phase: 'idle',
          activeHarness: 'antigravity',
          audioLevel: 0,
          lastTranscript: '',
          lastReply: '',
          lastAction: null,
          error: null,
          conversationId: null,
          updatedAt: 0,
        }}
        onToggle={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    expect(idleContainer.firstChild).toBeNull();
  });

  it('displays active listening state, Antigravity harness pill, and handles Done / Stop actions', async () => {
    const onToggle = vi.fn();
    const onStop = vi.fn();
    render(
      <VoiceOrb
        state={{
          phase: 'listening',
          activeHarness: 'antigravity',
          audioLevel: 0.45,
          lastTranscript: 'open YouTube',
          lastReply: '',
          lastAction: null,
          error: null,
          conversationId: null,
          updatedAt: 1,
        }}
        onToggle={onToggle}
        onStop={onStop}
      />,
    );

    expect(screen.getByText('Listening…')).toBeInTheDocument();
    expect(screen.getByText('Antigravity')).toBeInTheDocument();
    expect(screen.getByText(/open YouTube/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Finish speaking' }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Stop voice agent' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
