import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chat } from './Chat';
import { SideChatPanel } from './SideChatPanel';
import { appendQuote, prependQuotesToDraft, quotePreviewText } from '../lib/quotes';
import type { Message } from '../lib/types';

const apiMocks = vi.hoisted(() => ({
  getPresentationMode: vi.fn(async () => ({ defaultMode: 'auto', overrideMode: null, effectiveMode: 'auto' })),
  contextPreflight: vi.fn(async () => ({ available: false })),
  getTodos: vi.fn<() => Promise<unknown[]>>(async () => []),
  getSessionEvents: vi.fn<() => Promise<unknown[]>>(async () => []),
  createConversation: vi.fn(async () => ({ id: 'side-conv-1', title: 'Side chat', createdAt: 1, updatedAt: 1 })),
  saveTaskMeta: vi.fn(async () => ({ projects: [], tasks: {} })),
  saveConversationTools: vi.fn(async () => {}),
  sendMessage: vi.fn(async () => {}),
  messages: vi.fn<() => Promise<Message[]>>(async () => []),
  deleteConversation: vi.fn(async () => {}),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    listInstalledModels: async () => [],
    compactionStatus: async () => ({ keepLast: 10, checkpoint: null }),
    getPresentationMode: apiMocks.getPresentationMode,
    contextPreflight: apiMocks.contextPreflight,
    getTodos: apiMocks.getTodos,
    getSessionEvents: apiMocks.getSessionEvents,
    createConversation: apiMocks.createConversation,
    saveTaskMeta: apiMocks.saveTaskMeta,
    saveConversationTools: apiMocks.saveConversationTools,
    sendMessage: apiMocks.sendMessage,
    messages: apiMocks.messages,
    deleteConversation: apiMocks.deleteConversation,
  },
}));

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
});

function selectElementText(element: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  fireEvent(document, new Event('selectionchange'));
  fireEvent.mouseUp(element);
}

describe('quotes helper', () => {
  it('formats single and multi-line quotes as markdown blockquotes', () => {
    const quotes = appendQuote([], 'Line one\nLine two');
    expect(prependQuotesToDraft('What does this mean?', quotes)).toBe(
      '> Line one\n> Line two\n\nWhat does this mean?',
    );
    expect(prependQuotesToDraft('', quotes)).toBe('> Line one\n> Line two');
  });

  it('deduplicates identical quotes and truncates previews cleanly', () => {
    const first = appendQuote([], 'Exact same snippet');
    const second = appendQuote(first, '  Exact same snippet  ');
    expect(second).toHaveLength(1);
    expect(quotePreviewText('a'.repeat(80), 20)).toBe(`${'a'.repeat(19)}…`);
  });
});

describe('Chat message selection quoting and side question', () => {
  const sampleMessages: Message[] = [
    {
      id: 'u1',
      conversationId: 'c1',
      role: 'user',
      content: 'How does the voice pill work?',
      reasoning: '',
      status: 'complete',
      createdAt: 1,
    },
    {
      id: 'a1',
      conversationId: 'c1',
      role: 'assistant',
      content: 'Each style preview uses your active color and waveform instead of locking them together.',
      reasoning: '',
      status: 'complete',
      createdAt: 2,
    },
  ];

  it('shows Quote and Side Question toolbar on selection, attaches quote chip, and sends quoted context', async () => {
    const onSend = vi.fn(async () => {});
    const onSideQuestion = vi.fn();

    render(
      <Chat
        conversationKey="c1"
        messages={sampleMessages}
        generating={false}
        ready
        loading={false}
        onSend={onSend}
        onCancel={vi.fn()}
        onConfigure={vi.fn()}
        onSideQuestion={onSideQuestion}
      />,
    );

    const textNode = await screen.findByText(/Each style preview uses your active color/i);
    await act(async () => {
      selectElementText(textNode);
      await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
    });

    const toolbar = await screen.findByRole('toolbar', { name: 'Message selection actions' });
    expect(toolbar).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Quote/i }));

    expect(screen.queryByRole('toolbar', { name: 'Message selection actions' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Quoted excerpts')).toHaveTextContent(/Each style preview uses your active color/i);

    const textarea = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textarea, { target: { value: 'Can we make this optional?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith(
        '> Each style preview uses your active color and waveform instead of locking them together.\n\nCan we make this optional?',
      );
    });
    expect(screen.queryByLabelText('Quoted excerpts')).not.toBeInTheDocument();
  });

  it('supports removing a quote chip and triggering Side Question via button or Ctrl+E', async () => {
    const onSideQuestion = vi.fn();

    render(
      <Chat
        conversationKey="c1"
        messages={sampleMessages}
        generating={false}
        ready
        loading={false}
        onSend={vi.fn(async () => {})}
        onCancel={vi.fn()}
        onConfigure={vi.fn()}
        onSideQuestion={onSideQuestion}
      />,
    );

    const textNode = await screen.findByText(/Each style preview uses your active color/i);

    // Trigger Quote via Ctrl+L
    await act(async () => {
      selectElementText(textNode);
      await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
    });
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });
    expect(screen.getByLabelText('Quoted excerpts')).toBeInTheDocument();

    // Remove the quote chip
    fireEvent.click(screen.getByRole('button', { name: 'Remove quote' }));
    expect(screen.queryByLabelText('Quoted excerpts')).not.toBeInTheDocument();

    // Trigger Side Question via Ctrl+E
    await act(async () => {
      selectElementText(textNode);
      await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
    });
    fireEvent.keyDown(window, { key: 'e', ctrlKey: true });
    expect(onSideQuestion).toHaveBeenCalledWith(
      'Each style preview uses your active color and waveform instead of locking them together.',
    );
  });

  it('accepts a queued quote in SideChatPanel and includes it when sending', async () => {
    render(
      <SideChatPanel
        tabKey="side-1"
        active
        context={{ ready: true, modelLabel: 'Local model' }}
        queuedQuote={{ text: 'Saved configs migrate automatically in voice_agent.rs', seq: 1 }}
      />,
    );

    expect(screen.getByLabelText('Quoted excerpts')).toHaveTextContent(
      /Saved configs migrate automatically/i,
    );

    const input = screen.getByRole('textbox', { name: 'Side chat message' });
    fireEvent.change(input, { target: { value: 'Which file handles old mini settings?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send side chat message' }));

    await waitFor(() => {
      expect(apiMocks.sendMessage).toHaveBeenCalledWith(
        'side-conv-1',
        '> Saved configs migrate automatically in voice_agent.rs\n\nWhich file handles old mini settings?',
        expect.any(Function),
        [],
        [],
        false,
        undefined,
        undefined, undefined, undefined, 'lmcode',
      );
    });
  });
});
