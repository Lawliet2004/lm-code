import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ContextControl } from './ContextControl';

it('renders context usage without 80% auto-compaction controls or copy', () => {
  render(
    <ContextControl
      conversationId="chat"
      busy={false}
      usage={{ inputTokens: 700, responseReserve: 100, contextLength: 1000 }}
    />,
  );
  const trigger = screen.getByRole('button', { name: /Context 70% used/ });
  fireEvent.click(trigger);

  expect(screen.getByRole('dialog', { name: 'Context usage' })).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: /Auto-compact/i })).not.toBeInTheDocument();
  expect(screen.queryByText(/80%/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Auto-compaction/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/Enabled by default/i)).not.toBeInTheDocument();
  expect(screen.getByText('700 / 1,000 tokens')).toBeInTheDocument();
  expect(screen.getByText(/700 input \+ 100 reserved \/ 1,000 tokens/)).toBeInTheDocument();
});

it('shows measured cache reuse and prompt processing time', () => {
  render(
    <ContextControl
      conversationId="chat"
      busy={false}
      usage={{
        inputTokens: 1000,
        responseReserve: 100,
        contextLength: 4096,
        cachedTokens: 800,
        cacheHitRate: 0.8,
        cacheWriteTokens: 100,
        promptMs: 250,
      }}
    />,
  );
  const cache = screen.getByLabelText('Prompt cache usage');
  expect(cache).toHaveTextContent('800 input tokens reused (80% cache hit)');
  expect(cache).toHaveTextContent('100 written to cache');
  expect(cache).toHaveTextContent('0.25s prompt processing');
});

it('keeps missing cache metrics unknown and displays a measured cache miss', () => {
  const { rerender } = render(
    <ContextControl
      conversationId="chat"
      busy={false}
      usage={{ inputTokens: 1000, responseReserve: 100, contextLength: 4096 }}
    />,
  );
  expect(screen.queryByLabelText('Prompt cache usage')).not.toBeInTheDocument();
  rerender(
    <ContextControl
      conversationId="chat"
      busy={false}
      usage={{
        inputTokens: 1000,
        responseReserve: 100,
        contextLength: 4096,
        cachedTokens: 0,
        cacheHitRate: 0,
      }}
    />,
  );
  expect(screen.getByLabelText('Prompt cache usage')).toHaveTextContent(
    '0 input tokens reused (0% cache hit)',
  );
});

it('resets pinned popover state when switching chats and dismisses on Escape or outside click', () => {
  const { rerender } = render(<ContextControl conversationId="first" busy={false} />);
  const trigger = screen.getByRole('button', { name: 'Context usage details' });
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');

  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(trigger).toHaveFocus();

  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  fireEvent.pointerDown(document.body);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  rerender(<ContextControl conversationId="second" busy={false} />);
  expect(screen.getByRole('button', { name: 'Context usage details' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

it('supports manual history compaction when provided for an existing conversation', () => {
  const onCompact = vi.fn();
  render(
    <ContextControl
      conversationId="chat-1"
      busy={false}
      onCompact={onCompact}
      usage={{ inputTokens: 4200, responseReserve: 512, contextLength: 8192 }}
    />,
  );
  const compactBtn = screen.getByRole('button', { name: 'Compact history' });
  fireEvent.click(compactBtn);
  expect(onCompact).toHaveBeenCalledTimes(1);
});

it('does not count a million-context model output allowance as used history', () => {
  const { rerender } = render(
    <ContextControl
      conversationId="first"
      busy={false}
      usage={{ inputTokens: 4398, responseReserve: 393216, contextLength: 1048576, estimated: true }}
    />,
  );
  expect(screen.getByRole('button', { name: /Context 0% used/ })).toBeInTheDocument();
  expect(screen.getByText('4,398 / 1,048,576 tokens')).toBeInTheDocument();
  expect(screen.getByText(/Estimated: 4,398 input/)).toHaveTextContent('393,216 reserved');
  rerender(<ContextControl conversationId="fresh" busy={false} />);
  expect(screen.getByText('No usage measured yet')).toBeInTheDocument();
  expect(screen.queryByText('4,398 / 1,048,576 tokens')).not.toBeInTheDocument();
  rerender(
    <ContextControl
      conversationId="first"
      busy={false}
      usage={{ inputTokens: 4398, responseReserve: 393216, contextLength: 1048576 }}
    />,
  );
  expect(screen.getByText('4,398 / 1,048,576 tokens')).toBeInTheDocument();
});
