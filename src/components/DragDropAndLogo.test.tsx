import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatMark } from './ChatMark';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { AboutSettings } from './WorkspaceFeatureSettings';
import { Chat } from './Chat';
import { deliverToDropTarget, registerDropTarget } from '../lib/dropTargets';

describe('default logo and drag-and-drop surfaces', () => {
  it('renders the new logo image everywhere ChatMark and lmcode ProviderIcon are used', () => {
    const { container } = render(
      <div>
        <ChatMark />
        <ProviderIcon driver="lmcode" size={20} />
        <AboutSettings />
      </div>,
    );
    const marks = Array.from(container.querySelectorAll('img.chat-mark'));
    expect(marks.length).toBeGreaterThanOrEqual(3);
    for (const img of marks) {
      expect(img.getAttribute('src')).toBe('/icon.png');
    }
    const providerLogo = container.querySelector('img.ph-driver-local');
    expect(providerLogo).not.toBeNull();
    expect(providerLogo).toHaveStyle({ width: '20px', height: '20px' });
  });

  it('shows a drop overlay across the chat shell and attaches dropped PDFs and images', async () => {
    const { container } = render(
      <Chat
        messages={[]}
        generating={false}
        ready
        loading={false}
        onSend={vi.fn(async () => {})}
        onCancel={vi.fn()}
        onConfigure={vi.fn()}
      />,
    );
    const shell = container.querySelector('.chat-shell')!;
    expect(shell).toHaveAttribute('data-drop-zone', 'chat');

    const pdf = new File(['%PDF-1.7\nhello'], 'spec.pdf', { type: 'application/pdf' });
    const dataTransfer = {
      types: ['Files'],
      files: [pdf],
      items: [],
      dropEffect: '',
    };

    fireEvent.dragEnter(shell, { dataTransfer });
    expect(screen.getByText('Drop files, images, PDFs, or folders')).toBeInTheDocument();

    fireEvent.drop(shell, { dataTransfer });
    await waitFor(() => expect(screen.getByText('spec.pdf')).toBeInTheDocument());
    expect(screen.queryByText('Drop files, images, PDFs, or folders')).toBeNull();
  });

  it('renders the external native drop overlay when hovering the chat zone', () => {
    render(
      <Chat
        messages={[]}
        generating={false}
        ready
        loading={false}
        externalDragActive
        onSend={vi.fn(async () => {})}
        onCancel={vi.fn()}
        onConfigure={vi.fn()}
      />,
    );
    expect(screen.getByText('Drop files, images, PDFs, or folders')).toBeInTheDocument();
  });

  it('delivers native dropped attachments directly to a registered drop target element', () => {
    const target = document.createElement('div');
    const handler = vi.fn();
    const unregister = registerDropTarget(target, handler);

    const payload = {
      attachments: [{ id: '1', name: 'note.md', size: 2, content: 'hi' }],
      errors: [],
    };
    expect(deliverToDropTarget(target, payload)).toBe(true);
    expect(handler).toHaveBeenCalledWith(payload);

    unregister();
    expect(deliverToDropTarget(target, payload)).toBe(false);
  });
});
