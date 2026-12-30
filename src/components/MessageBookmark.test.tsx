import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, onTestFinished } from 'vitest';
import { bookmarks } from '../lib/bookmarks';
import { MessageBookmark } from './MessageBookmark';

it('saves and removes a named bookmark without storing message contents', () => {
  render(<MessageBookmark message={{ conversationId: 'a', id: 'b', role: 'assistant', status: 'complete', content: 'private message', reasoning: '', createdAt: 0 }} />);
  const proto = HTMLDialogElement.prototype;
  for (const method of ['showModal', 'close'] as const) {
    if (typeof proto[method] === 'function') continue;
    Object.defineProperty(proto, method, { configurable: true, value(this: HTMLDialogElement) {
      this.open = method === 'showModal';
      if (!this.open) this.dispatchEvent(new Event('close'));
    } });
    onTestFinished(() => { Reflect.deleteProperty(proto, method); });
  }
  fireEvent.click(screen.getByLabelText('Bookmark message'));
  fireEvent.change(screen.getByLabelText('Bookmark name'), { target: { value: 'Steps' } });
  fireEvent.click(screen.getByText('Save bookmark'));
  expect(bookmarks('a')).toEqual([{ id: 'b', name: 'Steps' }]);
  expect(localStorage.getItem('lmcode:bookmarks:a')).not.toContain('private message');
  fireEvent.click(screen.getByLabelText('Edit bookmark'));
  fireEvent.click(screen.getByText('Remove'));
  expect(bookmarks('a')).toEqual([]);
});
