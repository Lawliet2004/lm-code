import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  extractFileMentions,
  findActiveMention,
  formatMentionPath,
  rankWorkspaceSuggestions,
  removeFileMention,
} from './mentions';
import { Chat } from '../components/Chat';

describe('mentions helpers', () => {
  it('finds active @ and $ mentions at any cursor position and ignores emails', () => {
    expect(findActiveMention('@src/Ap', 7)).toEqual({
      trigger: '@',
      query: 'src/Ap',
      start: 0,
      end: 7,
    });
    expect(findActiveMention('Edit @chat and also check', 10)).toEqual({
      trigger: '@',
      query: 'chat',
      start: 5,
      end: 10,
    });
    expect(findActiveMention('(@lib/sk', 8)).toEqual({
      trigger: '@',
      query: 'lib/sk',
      start: 1,
      end: 8,
    });
    expect(findActiveMention('mail me@example.com', 19)).toBeNull();
    expect(findActiveMention('use $plan', 9)).toEqual({
      trigger: '$',
      query: 'plan',
      start: 4,
      end: 9,
    });
  });

  it('ranks exact basename and in-chat files above alphabetical path hits', () => {
    const known = new Map([['src/lib/sketch.ts', 'src/lib/sketch.ts']]);
    const ranked = rankWorkspaceSuggestions(
      [
        'src/a/chat_utils.ts',
        'src/components/Chat.tsx',
        'docs/chat-notes.md',
        'src/lib/sketch.ts',
        'src/components/Chat.test.tsx',
      ],
      'chat',
      known,
      5,
    );
    expect(ranked[0]).toEqual({ path: 'src/components/Chat.tsx', inChat: false });
    expect(ranked.some((r) => r.path === 'src/lib/sketch.ts')).toBe(false);

    const emptyQuery = rankWorkspaceSuggestions(['src/a.ts', 'src/b.ts'], '', known, 5);
    expect(emptyQuery[0]).toEqual({ path: 'src/lib/sketch.ts', inChat: true });
  });

  it('splits basename and parent directory cleanly', () => {
    expect(formatMentionPath('src/components/Chat.tsx')).toEqual({
      name: 'Chat.tsx',
      dir: 'src/components',
    });
    expect(formatMentionPath('GOAL.md')).toEqual({ name: 'GOAL.md', dir: '' });
  });

  it('extracts and removes plausible @file mentions while ignoring non-files', () => {
    const refs = extractFileMentions(
      'Prioritize @src/App.tsx:42-60, @./src\\lib\\sketch.ts. Skip @media, @param, @tauri-apps/api, and bob@example.com',
    );
    expect(refs).toEqual([
      { path: 'src/App.tsx', lineSpec: '42-60', raw: 'src/App.tsx:42-60' },
      { path: 'src/lib/sketch.ts', lineSpec: undefined, raw: './src\\lib\\sketch.ts' },
    ]);
    expect(removeFileMention('Edit @src/App.tsx:42-60 and test', 'src/App.tsx:42-60')).toBe(
      'Edit and test',
    );
  });
});

describe('Chat @ file prioritization UI', () => {
  const baseProps = {
    messages: [],
    generating: false,
    ready: true,
    loading: false,
    onSend: vi.fn().mockResolvedValue(undefined),
    onCancel: vi.fn(),
    onConfigure: vi.fn(),
  };

  it('shows prioritized file chips, opens on click, and removes on ×', () => {
    const onOpenFile = vi.fn();
    render(<Chat {...baseProps} projectPath="/repo" onOpenFile={onOpenFile} />);
    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, {
      target: { value: 'Update @src/components/Chat.tsx:12 and @GOAL.md' },
    });

    const chipBtn = screen.getByRole('button', { name: 'Chat.tsx:12' });
    fireEvent.click(chipBtn);
    expect(onOpenFile).toHaveBeenCalledWith('src/components/Chat.tsx', 12);

    fireEvent.click(screen.getByRole('button', { name: 'Remove src/components/Chat.tsx' }));
    expect(textbox).toHaveValue('Update and @GOAL.md');
  });

  it('hints when typing @ without an open project folder', () => {
    render(<Chat {...baseProps} />);
    const textbox = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textbox, { target: { value: '@' } });
    expect(screen.getByText('Open a project folder to mention workspace files with @.')).toBeInTheDocument();
  });
});
