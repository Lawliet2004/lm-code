import { describe, expect, it } from 'vitest';
import {
  browserOriginKey,
  extractPromptLocation,
  fileUrlLeafName,
  pathBaseName,
  pathParentName,
  resolveBrowserTabDisplay,
  resolveFolderTabDisplay,
  resolveTerminalTabDisplay,
  safeFaviconDataUrl,
  sanitizeDisplayTitle,
  shortenHomePath,
} from './tabLabels';

describe('tabLabels', () => {
  it('extracts base and parent names for POSIX and Windows paths', () => {
    expect(pathBaseName('/home/papan/Desktop/Projects/lm-code')).toBe('lm-code');
    expect(pathBaseName('/home/papan/Desktop/Projects/lm-code/')).toBe('lm-code');
    expect(pathBaseName('/')).toBe('/');
    expect(pathBaseName('///')).toBe('/');
    expect(pathBaseName('C:\\workspace')).toBe('workspace');
    expect(pathBaseName('C:\\workspace\\src\\main.ts')).toBe('main.ts');
    expect(pathBaseName('C:\\')).toBe('C:/');
    expect(pathBaseName('C:/')).toBe('C:/');
    expect(pathBaseName('')).toBe('');

    expect(pathParentName('src/components/index.ts')).toBe('components');
    expect(pathParentName('src/lib/index.ts')).toBe('lib');
    expect(pathParentName('README.md')).toBe('');
  });

  it('shortens home directory prefixes safely', () => {
    expect(shortenHomePath('/home/papan', '/home/papan')).toBe('~');
    expect(shortenHomePath('/home/papan/', '/home/papan/')).toBe('~');
    expect(shortenHomePath('/home/papan/Desktop/lm-code', '/home/papan')).toBe('~/Desktop/lm-code');
    expect(shortenHomePath('/home/papan2/docs', '/home/papan')).toBe('/home/papan2/docs');
    expect(shortenHomePath('C:\\Users\\Alice\\repo', 'C:\\Users\\Alice')).toBe('~/repo');
    expect(shortenHomePath('/tmp/work', '')).toBe('/tmp/work');
  });

  it('allows only bounded base64 PNG favicon data URLs', () => {
    expect(safeFaviconDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(safeFaviconDataUrl('data:image/svg+xml,<svg/>')).toBeNull();
    expect(safeFaviconDataUrl('https://evil.example/icon.png')).toBeNull();
    expect(safeFaviconDataUrl(`data:image/png;base64,${'A'.repeat(130 * 1024)}`)).toBeNull();
    expect(safeFaviconDataUrl(null)).toBeNull();
  });

  it('resolves browser tab display titles like a real browser', () => {
    expect(resolveBrowserTabDisplay({
      url: 'https://chatgpt.com/',
      pageTitle: 'ChatGPT',
    })).toEqual({ title: 'ChatGPT', linkKind: 'browser' });

    // Strips control characters and keeps PR/issue linkKind while showing real title when loaded.
    expect(resolveBrowserTabDisplay({
      url: 'https://github.com/org/repo/pull/42',
      pageTitle: 'Fix\n  tabs\tbug · Pull Request #42',
    })).toEqual({ title: 'Fix tabs bug · Pull Request #42', linkKind: 'pr' });

    // Before page title arrives, classified PR/issue links show PR #42 / Issue #7.
    expect(resolveBrowserTabDisplay({
      url: 'https://github.com/org/repo/pull/42',
      pageTitle: '',
    })).toEqual({ title: 'PR #42', linkKind: 'pr' });

    // Hostname keeps non-default port for local dev servers.
    expect(resolveBrowserTabDisplay({
      url: 'http://localhost:5173/dashboard',
    })).toEqual({ title: 'localhost:5173', linkKind: 'browser' });

    // Local file URLs decode percent encoding and use the filename when untitled.
    expect(fileUrlLeafName('file:///home/papan/Downloads/snake%20game.html?v=1#top')).toBe('snake game.html');
    expect(resolveBrowserTabDisplay({
      url: 'file:///home/papan/Downloads/snake%20game.html',
    })).toEqual({ title: 'snake game.html', linkKind: 'browser' });

    // Local HTML with a document title displays its title.
    expect(resolveBrowserTabDisplay({
      url: 'file:///home/papan/Downloads/snake%20game.html',
      pageTitle: 'Snake Game',
    })).toEqual({ title: 'Snake Game', linkKind: 'browser' });

    expect(resolveBrowserTabDisplay({
      url: 'about:blank',
      pageTitle: 'about:blank',
    })).toEqual({ title: 'Browser', linkKind: 'browser' });
  });

  it('tracks browser origin keys across SPA vs cross-origin navigations', () => {
    expect(browserOriginKey('https://chatgpt.com/')).toBe('https://chatgpt.com');
    expect(browserOriginKey('https://chatgpt.com/c/123')).toBe('https://chatgpt.com');
    expect(browserOriginKey('https://accounts.google.com/o/oauth2')).toBe('https://accounts.google.com');
    expect(browserOriginKey('file:///tmp/a.html')).toBe('file:///tmp/a.html');
    expect(browserOriginKey('file:///tmp/b.html')).toBe('file:///tmp/b.html');
    expect(browserOriginKey('about:blank')).toBeNull();
  });

  it('resolves terminal tab titles for idle shells, active commands, and OSC prompts', () => {
    expect(sanitizeDisplayTitle('hello\u0007\u001bworld')).toBe('hello world');
    expect(extractPromptLocation('papan@laptop: ~/Desktop/Projects/lm-code')).toBe('~/Desktop/Projects/lm-code');
    expect(extractPromptLocation('nvim Cargo.toml')).toBeNull();

    // Idle bash in project directory shows the directory name, with shortened path tooltip.
    expect(resolveTerminalTabDisplay({
      cwd: '/home/papan/Desktop/Projects/lm-code',
      home: '/home/papan',
      processName: 'bash',
      oscTitle: 'papan@laptop: ~/Desktop/Projects/lm-code',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: 'lm-code', tooltip: '~/Desktop/Projects/lm-code' });

    // Home directory displays ~.
    expect(resolveTerminalTabDisplay({
      cwd: '/home/papan',
      home: '/home/papan',
      processName: '-bash',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: '~', tooltip: '~' });

    // Running foreground app without custom OSC title shows `process — folder`.
    expect(resolveTerminalTabDisplay({
      cwd: '/home/papan/Desktop/Projects/lm-code/src-tauri',
      home: '/home/papan',
      processName: 'cargo',
      oscTitle: 'papan@laptop: ~/Desktop/Projects/lm-code/src-tauri',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: 'cargo — src-tauri', tooltip: 'cargo — ~/Desktop/Projects/lm-code/src-tauri' });

    // Running foreground app with its own OSC title shows that title.
    expect(resolveTerminalTabDisplay({
      cwd: '/home/papan/Desktop/Projects/lm-code',
      home: '/home/papan',
      processName: 'nvim',
      oscTitle: 'WorkspacePanel.tsx - NVIM',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: 'WorkspacePanel.tsx - NVIM', tooltip: 'WorkspacePanel.tsx - NVIM\n~/Desktop/Projects/lm-code' });

    // OSC prompt fallback when cwd is unavailable (e.g. non-Linux shell without OSC 7).
    expect(resolveTerminalTabDisplay({
      oscTitle: 'papan@laptop: ~/projects/demo',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: 'demo', tooltip: '~/projects/demo' });

    // Root fallback when cwd not yet emitted.
    expect(resolveTerminalTabDisplay({
      fallbackRoot: '/projects/alpha',
      fallbackTitle: 'Terminal 1',
    })).toEqual({ title: 'alpha', tooltip: '/projects/alpha' });

    // No root and no cwd falls back to Terminal N.
    expect(resolveTerminalTabDisplay({
      fallbackRoot: '',
      fallbackTitle: 'Terminal 2',
    })).toEqual({ title: 'Terminal 2', tooltip: 'Terminal 2' });
  });

  it('resolves folder tab names from the open workspace path', () => {
    expect(resolveFolderTabDisplay('/home/papan/Desktop/Projects/lm-code')).toEqual({
      title: 'lm-code',
      tooltip: '/home/papan/Desktop/Projects/lm-code',
    });
    expect(resolveFolderTabDisplay('C:/workspace')).toEqual({
      title: 'workspace',
      tooltip: 'C:/workspace',
    });
    expect(resolveFolderTabDisplay('')).toEqual({
      title: 'Files',
      tooltip: 'Files',
    });
  });
});
