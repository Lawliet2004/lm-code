import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, CodeXml, Copy, SquareTerminal, WrapText } from 'lucide-react';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { loadAppearance } from '../lib/appearance';
import { FileTypeIcon } from './FileTypeIcon';
import { ensureLanguageLoaded, hasLazyLanguage, highlightCode, languageLabel } from '../lib/highlight';

export interface CodeBlockProps {
  code: string;
  language?: string | null;
  /** Extra toolbar actions such as the Canvas button. */
  actions?: ReactNode;
  /** True while the block may still be growing. Large streaming blocks defer
      highlighting to the completed render to keep token-rate updates cheap. */
  streaming?: boolean;
  defaultWrap?: boolean;
  className?: string;
  /** A file path to show in the header instead of the language. */
  title?: string;
  /** Accessible label describing this block (default: "<lang> code block"). */
  ariaLabel?: string;
  /** Shown while lines are not wrapped, for blocks up to 2,000 lines. */
  lineNumbers?: boolean;
  /** Number of the first line, for an excerpt of a larger file. */
  firstLine?: number;
}

/** While a block is still streaming, highlighting past this size is deferred. */
const STREAMING_HIGHLIGHT_LIMIT = 2_000;

// Share a single ResizeObserver across all CodeBlock instances instead of
// allocating one observer per block in long conversations.
const codeBlockObservers = new WeakMap<Element, () => void>();
let sharedCodeBlockObserver: ResizeObserver | null | undefined;
function getSharedCodeBlockObserver(): ResizeObserver | null {
  if (sharedCodeBlockObserver !== undefined) return sharedCodeBlockObserver;
  sharedCodeBlockObserver = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver(entries => {
        for (const entry of entries) codeBlockObservers.get(entry.target)?.();
      });
  return sharedCodeBlockObserver;
}

/**
 * One code frame for every surface: assistant fences, command input, code
 * execution, file reads, structured results and artifacts. Highlighted markup
 * comes from highlight.js, which escapes its input; plain fallbacks are
 * escaped in highlightCode, so innerHTML is safe for untrusted source.
 * Copy always returns the exact underlying source, not the rendered markup.
 */
export const CodeBlock = memo(function CodeBlock({ code, language, actions, streaming = false, defaultWrap = false, className, title, ariaLabel, lineNumbers = false, firstLine = 1 }: CodeBlockProps) {
  const { copied, copyError, copyText } = useCopyFeedback();
  const [wrap, setWrap] = useState(() => defaultWrap || loadAppearance().wrapCode);
  const [overflows, setOverflows] = useState(false);
  const viewport = useRef<HTMLPreElement>(null);
  const codeRef = useRef(code);
  codeRef.current = code;
  const measureOverflowRef = useRef<() => void>(() => {});
  useEffect(() => {
    const pre = viewport.current;
    if (!pre || wrap) return;
    const scroller = pre.closest<HTMLElement>('.code-block-numbered') ?? pre;
    const measure = () => setOverflows(scroller.clientWidth ? scroller.scrollWidth > scroller.clientWidth : /[^\n]{121}/.test(codeRef.current));
    measureOverflowRef.current = measure;
    measure();
    const observer = getSharedCodeBlockObserver();
    if (!observer) return;
    codeBlockObservers.set(scroller, measure);
    observer.observe(scroller);
    return () => {
      codeBlockObservers.delete(scroller);
      observer.unobserve(scroller);
    };
  }, [wrap, lineNumbers]);
  useEffect(() => {
    if (wrap || streaming) return;
    measureOverflowRef.current();
  }, [code, wrap, streaming]);
  const [loadedLangRev, setLoadedLangRev] = useState(0);
  useEffect(() => {
    if (streaming || !language || !hasLazyLanguage(language)) return;
    let cancelled = false;
    void ensureLanguageLoaded(language).then(loaded => {
      if (!cancelled && loaded) setLoadedLangRev(v => v + 1);
    });
    return () => { cancelled = true; };
  }, [language, streaming]);
  const highlighted = useMemo(
    () => highlightCode(
      code,
      streaming && code.length > STREAMING_HIGHLIGHT_LIMIT ? null : language,
      { cache: !streaming },
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [code, language, streaming, loadedLangRev],
  );

  const label = languageLabel(language);
  const LanguageIcon = label === 'bash' || label === 'powershell' ? SquareTerminal : CodeXml;
  const lines = useMemo(() => lineNumbers && !wrap ? code.split('\n', 2001) : [], [code, lineNumbers, wrap]);
  const showNumbers = lines.length > 0 && lines.length <= 2000;
  const canWrap = overflows || wrap;

  return (
    <div className={`code-block-wrapper${wrap ? ' is-wrap' : ''}${className ? ` ${className}` : ''}`} aria-label={ariaLabel ?? `${label} code block`}>
      <div className="code-block-header">
        <span className="code-block-lang" data-language={highlighted.language ?? 'plain'}>{title ? <><FileTypeIcon path={title} size={14} />{title}</> : <><LanguageIcon size={15} aria-hidden="true" />{label}</>}</span>
        <span className="code-block-actions">
          {highlighted.truncated && <span className="code-block-note" title="Highlighting skipped for a large block">plain</span>}
          {actions}
          {canWrap && (
            <button
              type="button"
              className="code-block-copy-btn"
              onClick={() => setWrap(value => !value)}
              aria-pressed={wrap}
              aria-label={wrap ? 'Disable line wrap' : 'Wrap long lines'}
              title={wrap ? 'Disable line wrap' : 'Wrap long lines'}
            >
              <WrapText size={14} />
            </button>
          )}
          <button
            type="button"
            className="code-block-copy-btn"
            onClick={() => void copyText('code', code)}
            aria-label="Copy code block"
            title="Copy code"
          >
            {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            <span aria-live="polite">{copied ? 'Copied!' : 'Copy'}</span>
          </button>
        </span>
      </div>
      {copyError && <p className="code-block-copy-error" role="alert">Could not copy. Select the code and copy it manually.</p>}
      <div className={showNumbers ? "code-block-numbered" : undefined}>
        {showNumbers && <pre className="code-block-line-numbers" aria-hidden="true">{lines.map((_, i) => i + firstLine).join('\n')}</pre>}
        <pre ref={viewport} className="code-block-pre" tabIndex={0} aria-label={`${label} source`}>
          <code className={highlighted.language ? `hljs language-${highlighted.language}` : 'hljs'} dangerouslySetInnerHTML={{ __html: highlighted.html }} />
        </pre>
      </div>
    </div>
  );
});
