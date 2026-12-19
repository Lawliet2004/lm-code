import { useState, type ReactNode } from 'react';
import type { PreviewDocBlock, PreviewTextRun } from '../../lib/api';

function renderRuns(text: string, runs?: PreviewTextRun[]): ReactNode {
  if (!runs || runs.length === 0) return text;
  return runs.map((run, i) => {
    let node: ReactNode = run.text;
    if (run.code) node = <code>{node}</code>;
    if (run.bold) node = <strong>{node}</strong>;
    if (run.italic) node = <em>{node}</em>;
    if (run.underline) node = <u>{node}</u>;
    if (run.strike) node = <s>{node}</s>;
    return <span key={i}>{node}</span>;
  });
}

function renderHeading(level: number, content: ReactNode, key: number) {
  switch (Math.min(Math.max(level, 1), 6)) {
    case 1: return <h1 key={key}>{content}</h1>;
    case 2: return <h2 key={key}>{content}</h2>;
    case 3: return <h3 key={key}>{content}</h3>;
    case 4: return <h4 key={key}>{content}</h4>;
    case 5: return <h5 key={key}>{content}</h5>;
    default: return <h6 key={key}>{content}</h6>;
  }
}

export function WordDocumentViewer({
  title,
  docTitle,
  author,
  modified,
  blocks,
  plainText,
  truncated,
  convertedFrom,
  mode,
}: {
  title: string;
  docTitle?: string;
  author?: string;
  modified?: string;
  blocks: PreviewDocBlock[];
  plainText: string;
  truncated?: boolean;
  convertedFrom?: string;
  mode: 'preview' | 'source';
}) {
  const [showMeta] = useState(Boolean(docTitle || author || modified || convertedFrom));

  if (mode === 'source') {
    return (
      <div className="sidebar-doc-code">
        <pre className="sidebar-plain-text" tabIndex={0} aria-label={`${title} plain text`}>
          {plainText || '(Empty document)'}
        </pre>
      </div>
    );
  }

  return (
    <article className="sidebar-doc-prose sidebar-word-view" aria-label={`Word document ${title}`}>
      {showMeta && (
        <header className="sidebar-word-meta">
          {docTitle && <strong>{docTitle}</strong>}
          <div>
            {author && <span>Author: {author}</span>}
            {modified && <span>Modified: {modified.slice(0, 10)}</span>}
            {convertedFrom && <span>Converted from .{convertedFrom}</span>}
          </div>
        </header>
      )}
      {blocks.length === 0 ? (
        <p className="muted">This document contains no extractable text.</p>
      ) : (
        blocks.map((block, idx) => {
          if (block.kind === 'heading') {
            return renderHeading(block.level, renderRuns(block.text, block.runs), idx);
          }
          if (block.kind === 'table') {
            if (!block.rows.length) return null;
            return (
              <div key={idx} className="markdown-table-scroll" role="region" aria-label="Document table" tabIndex={0}>
                <table>
                  <thead>
                    <tr>{block.rows[0].map((cell, ci) => <th key={ci} scope="col">{cell}</th>)}</tr>
                  </thead>
                  <tbody>
                    {block.rows.slice(1).map((row, ri) => (
                      <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
          if (block.listLevel !== undefined) {
            return (
              <p
                key={idx}
                className="sidebar-word-bullet"
                style={{ paddingLeft: `${1.1 + Math.min(block.listLevel, 5) * 1.1}em` }}
              >
                <span aria-hidden="true" className="sidebar-bullet-dot">•</span>
                <span>{renderRuns(block.text, block.runs)}</span>
              </p>
            );
          }
          return <p key={idx}>{renderRuns(block.text, block.runs)}</p>;
        })
      )}
      {truncated && (
        <p className="sidebar-doc-meta">Document preview truncated at the safety limit. Open externally to view the full file.</p>
      )}
    </article>
  );
}
