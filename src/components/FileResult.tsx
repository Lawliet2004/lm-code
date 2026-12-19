import { useState } from 'react';
import { Check, ChevronRight, PanelRight } from 'lucide-react';
import { useSidebarRouter } from '../lib/sidebarContext';
import { TraceIcon } from './TraceIcon';
import { CodeBlock } from './CodeBlock';
import { languageFromPath } from '../lib/highlight';

export function FileResult({ initiallyOpen = false, path, content, totalLines, lineRange, sha256, raw }: { initiallyOpen?: boolean; path: string; content: string; totalLines?: number; lineRange?: string; sha256?: string; raw: unknown }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [inspected, setInspected] = useState(initiallyOpen);
  const [rawOpen, setRawOpen] = useState(false);
  const sidebar = useSidebarRouter();
  const lineCount = !lineRange && typeof totalLines === 'number' && totalLines >= 0 ? totalLines : undefined;
  const returnedLines = content ? content.replace(/\r?\n$/, '').split('\n').length : 0;
  return <details className="file-result" open={open} onToggle={event => { setOpen(event.currentTarget.open); if (event.currentTarget.open) setInspected(true); }}>
    <summary aria-label={`Read file ${path}${lineRange ? ` (${lineRange})` : ''}`} onClick={event => { event.preventDefault(); setInspected(true); setOpen(value => !value); }}>
      <TraceIcon kind="read" size={15} />
      <span className="file-result-label"><strong>Read</strong> <code className="file-result-path">{path}</code></span>
      <span className="file-result-range">{lineRange ?? <>{returnedLines} {returnedLines === 1 ? 'line' : 'lines'}{lineCount !== undefined && lineCount > returnedLines ? ` of ${lineCount}` : ''}</>}</span>
      <Check className="activity-check" size={14} aria-hidden="true" />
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
      <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
    </summary>
    {(open || inspected) && <div className="file-result-content">
      <CodeBlock code={content} language={languageFromPath(path)} defaultWrap className="file-read-code" ariaLabel={`Contents of ${path}`} />
      <details open={rawOpen} onToggle={event => setRawOpen(event.currentTarget.open)}>
        <summary onClick={event => { event.preventDefault(); setRawOpen(value => !value); }}>Request and raw result</summary>
        {rawOpen && <>
          {typeof totalLines === 'number' && <p className="file-fingerprint">{totalLines} total lines</p>}
          {sha256 && <p className="file-fingerprint">SHA-256 <code>{sha256}</code></p>}
          <CodeBlock code={JSON.stringify(raw, null, 2)} language="json" defaultWrap className="file-read-code" ariaLabel={`Raw result for ${path}`} />
        </>}
      </details>
    </div>}
  </details>;
}
