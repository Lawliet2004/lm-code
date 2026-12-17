import { describe, expect, it } from 'vitest';
import { collectKnownFiles, parseFileHref, parseInlineFileMention } from './fileLinks';
import type { Message } from './types';

describe('parseFileHref', () => {
  it('parses file:// URLs with line ranges and strips the active workspace prefix', () => {
    expect(parseFileHref('file:///home/papan/Desktop/Projects/lm-code/src/components/Chat.tsx#L1209-L1220', '/home/papan/Desktop/Projects/lm-code')).toEqual({
      path: 'src/components/Chat.tsx',
      line: 1209,
      endLine: 1220,
    });
    expect(parseFileHref('file:///C:/Projects/app/src/index.html#L42', 'C:\\Projects\\app')).toEqual({
      path: 'src/index.html',
      line: 42,
    });
  });

  it('parses relative workspace links and colon line suffixes', () => {
    expect(parseFileHref('./src/transcript.css:107')).toEqual({
      path: 'src/transcript.css',
      line: 107,
    });
    expect(parseFileHref('src/components/Chat.test.tsx#L10')).toEqual({
      path: 'src/components/Chat.test.tsx',
      line: 10,
    });
  });

  it('ignores external URLs, anchors, and parent traversal paths', () => {
    expect(parseFileHref('https://example.com/Chat.tsx')).toBeNull();
    expect(parseFileHref('http://localhost:3000/app.ts')).toBeNull();
    expect(parseFileHref('mailto:user@example.com')).toBeNull();
    expect(parseFileHref('#section-1')).toBeNull();
    expect(parseFileHref('javascript:alert(1)')).toBeNull();
    expect(parseFileHref('../secret.ts')).toBeNull();
  });

  it('decodes percent-encoded file paths', () => {
    expect(parseFileHref('file:///work/my%20app/src/My%20File.tsx#L5', '/work/my app')).toEqual({
      path: 'src/My File.tsx',
      line: 5,
    });
  });
});

describe('parseInlineFileMention', () => {
  it('recognizes unambiguous file references and resolves basenames from known files', () => {
    const known = new Map<string, string>([
      ['Chat.tsx', 'src/components/Chat.tsx'],
      ['src/components/Chat.tsx', 'src/components/Chat.tsx'],
      ['transcript.css', 'src/transcript.css'],
    ]);
    expect(parseInlineFileMention('Chat.tsx', known)).toEqual({
      path: 'src/components/Chat.tsx',
      display: 'Chat.tsx',
    });
    expect(parseInlineFileMention('src/components/Chat.test.tsx:555', known)).toEqual({
      path: 'src/components/Chat.test.tsx',
      display: 'src/components/Chat.test.tsx:555',
      line: 555,
    });
    expect(parseInlineFileMention('index.html')).toEqual({
      path: 'index.html',
      display: 'index.html',
    });
    expect(parseInlineFileMention('Cargo.toml')).toEqual({
      path: 'Cargo.toml',
      display: 'Cargo.toml',
    });
    expect(parseInlineFileMention('Dockerfile')).toEqual({
      path: 'Dockerfile',
      display: 'Dockerfile',
    });
  });

  it('rejects ordinary code identifiers, commands, URLs, and versions', () => {
    for (const sample of [
      'done',
      'Tokens',
      'Tools',
      'npm run typecheck',
      'graphify-out',
      'items.map',
      'console.log',
      'tick()',
      'v1.2.3',
      'https://example.com/a.ts',
      '../outside.ts',
      'window.location',
      'foo.bar',
      'a.c',
      'Next.js',
      'Node.js',
      'highlight.js',
    ]) {
      expect(parseInlineFileMention(sample), sample).toBeNull();
    }
  });

  it('allows paths with slashes for short extensions and log files', () => {
    expect(parseInlineFileMention('src/main.c')).toEqual({
      path: 'src/main.c',
      display: 'src/main.c',
    });
    expect(parseInlineFileMention('logs/server.log')).toEqual({
      path: 'logs/server.log',
      display: 'logs/server.log',
    });
  });
});

describe('collectKnownFiles', () => {
  it('collects workspace-relative paths and basenames from tool messages', () => {
    const base: Message = { id: 'm1', conversationId: 'c1', role: 'tool', content: '', reasoning: '', status: 'complete', createdAt: 1 };
    const messages: Message[] = [
      {
        ...base,
        id: 't1',
        content: JSON.stringify({
          request: { name: 'read_file', arguments: { path: '/repo/src/components/Chat.tsx' } },
          result: { path: '/repo/src/components/Chat.tsx', content: '1: hi' },
        }),
      },
      {
        ...base,
        id: 't2',
        content: JSON.stringify({
          request: { name: 'edit_file', arguments: { path: 'src/transcript.css' } },
          result: { status: 'success', data: { changes: [{ path: 'src/transcript.css', kind: 'edit' }] } },
        }),
      },
    ];
    const known = collectKnownFiles(messages, [], '/repo');
    expect(known.get('Chat.tsx')).toBe('src/components/Chat.tsx');
    expect(known.get('src/components/Chat.tsx')).toBe('src/components/Chat.tsx');
    expect(known.get('transcript.css')).toBe('src/transcript.css');
  });
});
