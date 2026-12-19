import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fileIconKind, FileTypeIcon } from './FileTypeIcon';

describe('FileTypeIcon', () => {
  it('classifies React, React test, TypeScript, JavaScript, HTML, CSS, Rust, Python, JSON, and Markdown files', () => {
    expect(fileIconKind('src/components/Chat.tsx')).toBe('react');
    expect(fileIconKind('src/components/Chat.test.tsx')).toBe('react-test');
    expect(fileIconKind('src/App.spec.jsx')).toBe('react-test');
    expect(fileIconKind('src/lib/api.ts')).toBe('ts');
    expect(fileIconKind('scripts/build.mjs')).toBe('js');
    expect(fileIconKind('index.html')).toBe('html');
    expect(fileIconKind('src/transcript.css')).toBe('css');
    expect(fileIconKind('src/theme.scss')).toBe('scss');
    expect(fileIconKind('package.json')).toBe('json');
    expect(fileIconKind('src-tauri/src/commands.rs')).toBe('rust');
    expect(fileIconKind('scripts/check.py')).toBe('python');
    expect(fileIconKind('README.md')).toBe('markdown');
    expect(fileIconKind('Cargo.toml')).toBe('toml');
    expect(fileIconKind('Dockerfile')).toBe('docker');
    expect(fileIconKind('report.docx')).toBe('word');
    expect(fileIconKind('budget.xlsx')).toBe('excel');
    expect(fileIconKind('deck.pptx')).toBe('powerpoint');
    expect(fileIconKind('data.csv')).toBe('csv');
    expect(fileIconKind('bundle.zip')).toBe('archive');
    expect(fileIconKind('track.mp3')).toBe('audio');
    expect(fileIconKind('clip.mp4')).toBe('video');
    expect(fileIconKind('notes.txt')).toBe('text');
    expect(fileIconKind('deploy.bash')).toBe('shell');
    expect(fileIconKind('prog.bin')).toBe('binary');
    expect(fileIconKind('unknown.xyz')).toBe('file');
  });

  it('renders an accessible hidden svg with the matching data-file-icon attribute', () => {
    const { container, rerender } = render(<FileTypeIcon path="src/components/Chat.tsx" />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('data-file-icon', 'react');

    rerender(<FileTypeIcon path="src/components/Chat.test.tsx" />);
    expect(container.querySelector('svg')).toHaveAttribute('data-file-icon', 'react-test');

    rerender(<FileTypeIcon path="index.html" />);
    expect(container.querySelector('svg')).toHaveAttribute('data-file-icon', 'html');
  });
});
