import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EditorIcon } from './EditorIcon';

describe('EditorIcon', () => {
  it('renders built-in brand marks for known editors and a fallback mark for unknown editors', () => {
    for (const id of ['vscode', 'zed', 'kiro', 'intellij-idea', 'cursor', 'windsurf', 'pycharm', 'sublime-text']) {
      const { container } = render(<EditorIcon editorId={id} size={15} />);
      const svg = container.querySelector('svg');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveClass(`editor-brand-${id}`);
      expect(svg).toHaveAttribute('width', '15');
    }

    const { container } = render(<EditorIcon editorId="future-unknown-editor" size={14} />);
    const fallbackSvg = container.querySelector('svg');
    expect(fallbackSvg).toBeInTheDocument();
    expect(fallbackSvg).toHaveClass('editor-brand-future-unknown-editor');
    expect(fallbackSvg).toHaveAttribute('width', '14');
  });

  it('produces distinct gradient IDs across multiple instances', () => {
    const { container } = render(
      <>
        <EditorIcon editorId="intellij-idea" />
        <EditorIcon editorId="intellij-idea" />
      </>,
    );
    const gradients = [...container.querySelectorAll('linearGradient')].map(el => el.getAttribute('id'));
    expect(gradients).toHaveLength(2);
    expect(gradients[0]).toBeTruthy();
    expect(gradients[0]).not.toBe(gradients[1]);
  });
});
