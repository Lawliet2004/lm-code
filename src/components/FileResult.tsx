import { useMemo, useState, useEffect } from 'react';
import { ChevronRight, PanelRight } from 'lucide-react';
import { useSidebarRouter } from '../lib/sidebarContext';
import { TraceIcon } from './TraceIcon';
import { CodeBlock } from './CodeBlock';
import { Disclosure } from './Disclosure';
import { splitNumberedText } from '../lib/numberedText';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';

export function FileResult({ initiallyOpen = false, path, content, totalLines, lineRange, sha256, raw }: { initiallyOpen?: boolean; path: string; content: string; totalLines?: number; lineRange?: string; sha256?: string; raw: unknown }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [inspected, setInspected] = useState(initiallyOpen);
  useEffect(() => {
    if (initiallyOpen) { setOpen(true); setInspected(true); }
  }, [initiallyOpen]);
  const [rawOpen, setRawOpen] = useState(false);
  const sidebar = useSidebarRouter();
  const lineCount = !lineRange && typeof totalLines === 'number' && totalLines >= 0 ? totalLines : undefined;
  const language = languageFromPath(path);
  // Prose reads better wrapped. Code keeps its lines, so its numbers line up.
  const prose = !language || language === 'markdown' || language === 'plaintext';
  const shown = open || inspected;
  const source = useMemo(() => shown ? splitNumberedText(content) : undefined, [shown, content]);
  const returnedLines = content ? content.replace(/\r?\n$/, '').split('\n').length : 0;
  return <Disclosure className="file-result" open={open} onOpenChange={next => { setOpen(next); setInspected(true); }}>
    <summary aria-label={`Read file ${path}${lineRange ? ` (${lineRange})` : ''}`}>
      <TraceIcon kind="read" size={15} />
      <span className="file-result-label"><strong>Read</strong> <code className="file-result-path">{path}</code></span>
      <span className="header-right">
      <span className="file-result-range">{lineRange ?? <>{returnedLines} {returnedLines === 1 ? 'line' : 'lines'}{lineCount !== undefined && lineCount > returnedLines ? ` of ${lineCount}` : ''}</>}</span>
      {sidebar && path && path !== 'File' && (
        <button
          type="button"
          className="icon-action-btn file-result-open-sidebar"
          aria-label={`Open ${path} in right sidebar`}
          title="Open in right sidebar"
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            sidebar.openFile(path);
          }}
        >
          <PanelRight size={13} aria-hidden="true" />
        </button>
      )}
      </span>
      <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
    </summary>
    {source && <div className="file-result-content">
      <CodeBlock code={source.text} firstLine={source.firstLine} lineNumbers={source.firstLine !== undefined} language={language} defaultWrap={prose} className="file-read-code" ariaLabel={`Contents of ${path}`} />
      <details open={rawOpen} onToggle={event => setRawOpen(event.currentTarget.open)}>
        <summary onClick={event => { event.preventDefault(); setRawOpen(value => !value); }}>Request and raw result</summary>
        {rawOpen && <>
          {typeof totalLines === 'number' && <p className="file-fingerprint">{totalLines} total lines</p>}
          {sha256 && <p className="file-fingerprint">SHA-256 <code>{sha256}</code></p>}
          <CodeBlock code={JSON.stringify(raw, null, 2)} language="json" defaultWrap className="file-read-code" ariaLabel={`Raw result for ${path}`} />
        </>}
      </details>
    </div>}
  </Disclosure>;
}
