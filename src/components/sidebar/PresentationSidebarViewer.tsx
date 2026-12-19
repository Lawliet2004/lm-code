import { useState } from 'react';
import { ChevronLeft, ChevronRight, StickyNote } from 'lucide-react';
import type { PreviewPresentationSlide } from '../../lib/api';

function SlideCard({ slide, aspectRatio }: { slide: PreviewPresentationSlide; aspectRatio: string }) {
  return (
    <article className="sidebar-slide-card" style={{ aspectRatio }} aria-label={`Slide ${slide.number}: ${slide.title}`}>
      <header className="sidebar-slide-head">
        <span className="sidebar-slide-num">{slide.number}</span>
        <h3>{slide.title}</h3>
      </header>
      <div className="sidebar-slide-content">
        {slide.blocks.length === 0 ? (
          <p className="muted">No text blocks on this slide.</p>
        ) : (
          slide.blocks.map((block, idx) => {
            if (block.kind === 'table') {
              if (!block.rows.length) return null;
              return (
                <div key={idx} className="markdown-table-scroll" role="region" aria-label="Slide table" tabIndex={0}>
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
            return (
              <p
                key={idx}
                className={block.bullet ? 'sidebar-slide-bullet' : 'sidebar-slide-para'}
                style={{ paddingLeft: `${block.bullet ? 1.1 : 0}em`, marginLeft: `${Math.min(block.level, 5) * 1.0}em` }}
              >
                {block.bullet && <span aria-hidden="true" className="sidebar-bullet-dot">•</span>}
                <span>{block.text}</span>
              </p>
            );
          })
        )}
      </div>
      {slide.notes && (
        <details className="sidebar-slide-notes">
          <summary><StickyNote size={12} aria-hidden="true" /><span>Speaker notes</span></summary>
          <p>{slide.notes}</p>
        </details>
      )}
    </article>
  );
}

export function PresentationSidebarViewer({
  title,
  slides,
  width,
  height,
  truncated,
  convertedFrom,
  viewMode,
}: {
  title: string;
  slides: PreviewPresentationSlide[];
  width?: number;
  height?: number;
  truncated?: boolean;
  convertedFrom?: string;
  viewMode: 'single' | 'all';
}) {
  const [index, setIndex] = useState(0);
  const safeIndex = Math.min(index, Math.max(0, slides.length - 1));
  const current = slides[safeIndex];
  const aspectRatio = width && height && width > 0 && height > 0
    ? `${(width / height).toFixed(3)} / 1`
    : '16 / 9';

  if (!slides.length) {
    return (
      <div className="sidebar-doc-empty">
        <p>This presentation contains no extractable slides.</p>
      </div>
    );
  }

  return (
    <div className="sidebar-deck" aria-label={`Presentation ${title}`}>
      {convertedFrom && (
        <p className="sidebar-doc-meta sidebar-sheet-note">Converted from .{convertedFrom}</p>
      )}
      {viewMode === 'single' && current ? (
        <>
          <div className="sidebar-pdf-pager">
            <button
              type="button"
              className="icon-button"
              aria-label="Previous slide"
              disabled={safeIndex <= 0}
              onClick={() => setIndex(i => Math.max(0, i - 1))}
            >
              <ChevronLeft size={14} />
            </button>
            <span>Slide {current.number} of {slides.length}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Next slide"
              disabled={safeIndex >= slides.length - 1}
              onClick={() => setIndex(i => Math.min(slides.length - 1, i + 1))}
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="sidebar-deck-stage">
            <SlideCard slide={current} aspectRatio={aspectRatio} />
          </div>
          {slides.length > 1 && (
            <nav className="sidebar-deck-strip" aria-label="Slide navigation">
              {slides.map((s, i) => (
                <button
                  key={s.number}
                  type="button"
                  className={i === safeIndex ? 'active' : ''}
                  aria-current={i === safeIndex ? 'true' : undefined}
                  title={`Slide ${s.number}: ${s.title}`}
                  onClick={() => setIndex(i)}
                >
                  <span>{s.number}</span>
                </button>
              ))}
            </nav>
          )}
        </>
      ) : (
        <div className="sidebar-deck-all">
          {slides.map(slide => (
            <SlideCard key={slide.number} slide={slide} aspectRatio="auto" />
          ))}
        </div>
      )}
      {truncated && (
        <p className="sidebar-doc-meta sidebar-sheet-note">Slide deck truncated at the safety limit. Open externally for all slides.</p>
      )}
    </div>
  );
}
