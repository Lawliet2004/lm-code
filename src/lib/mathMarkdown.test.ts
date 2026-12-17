import { describe, expect, it } from 'vitest';
import { mathMarkdown } from './mathMarkdown';

describe('model math delimiters', () => {
  it('normalizes complete inline and display LaTeX', () => {
    expect(mathMarkdown('Use \\(x^2\\).\n\\[\\frac{a}{b}\\]')).toBe('Use $$x^2$$.\n\n$$\n\\frac{a}{b}\n$$\n');
  });

  it('normalizes single-dollar inline math including symbols, underscores, hyphens, and parentheses', () => {
    expect(
      mathMarkdown(
        'Rational $4\\times 4$ over $\\mathbb{F}_2$ / $\\mathbb{F}_p$ / $\\mathbb{Q}$ and $G$-equivariant ($G \\le GL_4^3 \\rtimes S_3$) inside $\\le 3.5$ GB.',
      ),
    ).toBe(
      'Rational $$4\\times 4$$ over $$\\mathbb{F}_2$$ / $$\\mathbb{F}_p$$ / $$\\mathbb{Q}$$ and $$G$$-equivariant ($$G \\le GL_4^3 \\rtimes S_3$$) inside $$\\le 3.5$$ GB.',
    );
  });

  it('normalizes angle-bracket math, escaped dollars inside math, and soft-wrapped inline math', () => {
    expect(mathMarkdown('Subgroup $<x>$ with ($G\n\\le GL_4^3 \\rtimes S_3$) and $\\text{\\$1}$.')).toBe(
      'Subgroup $$<x>$$ with ($$G\n\\le GL_4^3 \\rtimes S_3$$) and $$\\text{\\$1}$$.',
    );
  });

  it('promotes standalone single-line $$...$$ and preserves inline $$...$$', () => {
    expect(mathMarkdown('$$ \\sum_{i=1}^n i = \\frac{n(n+1)}{2} $$')).toBe(
      '$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$',
    );
    expect(mathMarkdown('Inline $$x^2$$ stays inline.')).toBe('Inline $$x^2$$ stays inline.');
    expect(mathMarkdown('> $$ E = mc^2 $$')).toBe('> $$\n> E = mc^2\n> $$');
  });

  it('wraps bare top-level KaTeX display environments without double-wrapping inside $$', () => {
    expect(mathMarkdown('\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}')).toBe(
      '\n$$\n\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}\n$$\n',
    );
    const alreadyWrapped = '$$\n\\begin{align*}\na &= b\n\\end{align*}\n$$';
    expect(mathMarkdown(alreadyWrapped)).toBe(alreadyWrapped);
  });

  it('keeps currency literal even when math follows on the same line', () => {
    expect(mathMarkdown('Costs $5 and $10, and $x^2$ is quadratic.')).toBe(
      'Costs $5 and $10, and $$x^2$$ is quadratic.',
    );
    expect(mathMarkdown('Range $5-$10 or $100/$200, so $x > 0$.')).toBe(
      'Range $5-$10 or $100/$200, so $$x > 0$$.',
    );
  });

  it.each([
    '```python\nexpression = "\\(x\\)"\n```',
    '```python\nexpression = "$x^2$"\n```',
    '```python\nexpression = "\\(x\\)"',
    'Use `\\(x\\)` and `$x^2$` as delimiters.',
    '    \\[literal\\]',
    '    $literal$',
    '[docs](https://example.com/\\(x\\))',
    '[docs](https://example.com/$x$)',
    '<span title="\\(x\\)">text</span>',
    '<span title="$x$">text</span>',
    '\\\\(escaped\\)',
    '\\$5 and \\$10',
    'Partial \\(x',
    'Partial $x^2',
    'Plain $5 and $10.',
    'Range $100-$200 and ($5) to ($10).',
    'Prices US$5 and US$10.',
  ])('preserves literal content: %s', source => {
    expect(mathMarkdown(source)).toBe(source);
  });
});
