import { describe, expect, it } from 'vitest';
import {
  classifyExternalLink,
  detectPreviewKind,
  hasCodeMirrorGrammar,
  isCodePath,
  isImagePath,
  isMarkdownPath,
  isPdfPath,
  isPlainPrimaryClick,
  prettyFormatJson,
} from './sidebarLinks';

describe('sidebarLinks', () => {
  it('classifies pull requests, merge requests, issues, and general browser links', () => {
    expect(classifyExternalLink('https://github.com/acme/web/pull/42')).toEqual({
      kind: 'pr',
      url: 'https://github.com/acme/web/pull/42',
      title: 'PR #42',
      number: 42,
      repo: 'acme/web',
    });
    expect(classifyExternalLink('https://github.com/acme/web/issues/17')).toEqual({
      kind: 'issue',
      url: 'https://github.com/acme/web/issues/17',
      title: 'Issue #17',
      number: 17,
      repo: 'acme/web',
    });
    expect(classifyExternalLink('https://gitlab.example.com/team/sub/app/-/merge_requests/9')).toMatchObject({
      kind: 'pr',
      title: 'MR #9',
      number: 9,
    });
    expect(classifyExternalLink('https://gitlab.example.com/team/app/-/issues/12')).toMatchObject({
      kind: 'issue',
      title: 'Issue #12',
      number: 12,
    });
    expect(classifyExternalLink('https://bitbucket.org/ws/repo/pull-requests/5')).toMatchObject({
      kind: 'pr',
      title: 'PR #5',
      number: 5,
    });
    expect(classifyExternalLink('https://www.example.org/docs/guide')).toEqual({
      kind: 'browser',
      url: 'https://www.example.org/docs/guide',
      title: 'example.org',
    });
  });

  it('rejects unsafe schemes and credential-bearing URLs', () => {
    expect(classifyExternalLink('javascript:alert(1)')).toBeNull();
    expect(classifyExternalLink('file:///etc/passwd')).toBeNull();
    expect(classifyExternalLink('data:text/html,hi')).toBeNull();
    expect(classifyExternalLink('https://user:pass@example.com/pull/1')).toBeNull();
  });

  it('detects file categories and CodeMirror grammar coverage accurately', () => {
    expect(isImagePath('shot.png')).toBe(true);
    expect(isImagePath('vector.svg')).toBe(false);
    expect(isImagePath('diagram.svg', 'image/svg+xml')).toBe(false);
    expect(isPdfPath('spec.pdf')).toBe(true);
    expect(isPdfPath('blob', 'application/pdf')).toBe(true);
    expect(isMarkdownPath('README.md')).toBe(true);
    expect(isCodePath('Dockerfile')).toBe(true);
    expect(isCodePath('config.yaml')).toBe(true);

    expect(detectPreviewKind('photo.webp')).toBe('image');
    expect(detectPreviewKind('report.pdf')).toBe('pdf');
    expect(detectPreviewKind('notes.md')).toBe('markdown');
    expect(detectPreviewKind('page.html')).toBe('html');
    expect(detectPreviewKind('patch.diff')).toBe('diff');
    expect(detectPreviewKind('data.json')).toBe('json');
    expect(detectPreviewKind('rows.tsv')).toBe('table');
    expect(detectPreviewKind('config.yaml')).toBe('code');
    expect(detectPreviewKind('readme.txt')).toBe('text');
    expect(detectPreviewKind('snippet', null, 'python')).toBe('code');

    expect(hasCodeMirrorGrammar('main.ts')).toBe(true);
    expect(hasCodeMirrorGrammar('config.yaml')).toBe(false);
    expect(hasCodeMirrorGrammar('schema.sql')).toBe(false);
  });

  it('pretty-formats minified JSON and ignores invalid JSON', () => {
    expect(prettyFormatJson('{"a":1,"b":[2,3]}')).toEqual({
      formatted: '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}',
      changed: true,
    });
    expect(prettyFormatJson('not json')).toEqual({ formatted: 'not json', changed: false });
  });

  it('only intercepts unmodified primary clicks', () => {
    expect(isPlainPrimaryClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false })).toBe(true);
    expect(isPlainPrimaryClick({ button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false })).toBe(false);
    expect(isPlainPrimaryClick({ button: 0, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, defaultPrevented: false })).toBe(false);
    expect(isPlainPrimaryClick({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false })).toBe(false);
  });
});
