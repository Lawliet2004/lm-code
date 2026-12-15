// Genuinely interactive Flashcard Deck with smooth flip animation, keyboard
// controls, shuffle, Known / Needs Revision tracking, revision filter, mastery
// progress bar, and local SQLite persistence (with localStorage fallback).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, RotateCcw, Shuffle, AlertCircle } from 'lucide-react';
import type { FlashcardsArtifact } from '../artifacts/schema';
import { api, nativeAvailable } from '../../lib/api';

interface DeckProgressState {
  status: Record<string, 'known' | 'revision'>;
}

function storageKey(conversationId: string | undefined, artifactId: string) {
  return `locallm:kw:flashcards:${conversationId ?? 'global'}:${artifactId}`;
}

export interface FlashcardDeckProps {
  artifact: FlashcardsArtifact;
  conversationId?: string;
  messageId?: string;
}

export function FlashcardDeck({ artifact, conversationId, messageId }: FlashcardDeckProps) {
  const [order, setOrder] = useState<string[]>(() => artifact.cards.map((c) => c.id));
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [filter, setFilter] = useState<'all' | 'revision'>('all');
  const [cardStatus, setCardStatus] = useState<Record<string, 'known' | 'revision'>>(() => {
    try {
      const raw = localStorage.getItem(storageKey(conversationId, artifact.id));
      if (raw) {
        const parsed = JSON.parse(raw) as DeckProgressState;
        if (parsed && typeof parsed.status === 'object') return parsed.status;
      }
    } catch {
      /* ignore unavailable storage */
    }
    return {};
  });

  // Sync card list and reload localStorage progress when artifact or conversation changes.
  useEffect(() => {
    setOrder(artifact.cards.map((c) => c.id));
    setIndex(0);
    setFlipped(false);
    setShowHint(false);
    setFilter('all');
    try {
      const raw = localStorage.getItem(storageKey(conversationId, artifact.id));
      if (raw) {
        const parsed = JSON.parse(raw) as DeckProgressState;
        if (parsed && typeof parsed.status === 'object' && parsed.status) {
          setCardStatus(parsed.status);
          return;
        }
      }
    } catch {
      /* ignore unavailable storage */
    }
    setCardStatus({});
  }, [artifact.id, artifact.cards, conversationId]);

  // Restore persisted SQLite progress on mount in native desktop app.
  useEffect(() => {
    if (!nativeAvailable || !api.getLearningProgress) return;
    let cancelled = false;
    void api
      .getLearningProgress(conversationId ?? null)
      .then((rows) => {
        if (cancelled) return;
        const match = rows.find((r) => r.artifactKey === artifact.id && r.kind === 'flashcards');
        const status = match?.state?.status;
        if (status && typeof status === 'object' && !Array.isArray(status)) {
          setCardStatus(status as Record<string, 'known' | 'revision'>);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [artifact.id, conversationId]);

  const cardMap = useMemo(
    () => new Map(artifact.cards.map((c) => [c.id, c])),
    [artifact.cards],
  );

  const visibleCards = useMemo(() => {
    const ordered = order.map((id) => cardMap.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c));
    if (filter === 'revision') {
      return ordered.filter((c) => cardStatus[c.id] !== 'known');
    }
    return ordered;
  }, [order, cardMap, filter, cardStatus]);

  const safeIndex = Math.min(index, Math.max(0, visibleCards.length - 1));
  const current = visibleCards[safeIndex];

  const knownCount = artifact.cards.filter((c) => cardStatus[c.id] === 'known').length;
  const revisionCount = artifact.cards.filter((c) => cardStatus[c.id] === 'revision').length;
  const pct = artifact.cards.length ? Math.round((knownCount / artifact.cards.length) * 100) : 0;

  const persistProgress = useCallback(
    (nextStatus: Record<string, 'known' | 'revision'>) => {
      const nextKnown = artifact.cards.filter((c) => nextStatus[c.id] === 'known').length;
      const nextScore = artifact.cards.length
        ? Number(((nextKnown / artifact.cards.length) * 100).toFixed(1))
        : 0;
      try {
        localStorage.setItem(
          storageKey(conversationId, artifact.id),
          JSON.stringify({
            status: nextStatus, title: artifact.title, total: artifact.cards.length,
            mastered: nextKnown, score: nextScore, updatedAt: Date.now(),
          }),
        );
      } catch {
        /* ignore quota */
      }
      if (nativeAvailable && api.saveLearningProgress) {
        void api
          .saveLearningProgress({
            conversationId: conversationId ?? null,
            messageId: messageId ?? null,
            artifactKey: artifact.id,
            kind: 'flashcards',
            title: artifact.title,
            state: { status: nextStatus },
            score: nextScore,
            total: artifact.cards.length,
            mastered: nextKnown,
          })
          .catch(() => {});
      }
    },
    [artifact.cards, artifact.id, artifact.title, conversationId, messageId],
  );

  const mark = (state: 'known' | 'revision') => {
    if (!current) return;
    const next = { ...cardStatus, [current.id]: state };
    setCardStatus(next);
    persistProgress(next);
    setFlipped(false);
    setShowHint(false);
    if (safeIndex < visibleCards.length - 1) {
      setIndex(safeIndex + 1);
    }
  };

  const shuffle = () => {
    const copy = [...order];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    setOrder(copy);
    setIndex(0);
    setFlipped(false);
    setShowHint(false);
  };

  const resetProgress = () => {
    setCardStatus({});
    persistProgress({});
    setFilter('all');
    setIndex(0);
    setFlipped(false);
  };

  const goPrev = () => {
    setIndex((i) => Math.max(0, i - 1));
    setFlipped(false);
    setShowHint(false);
  };

  const goNext = () => {
    setIndex((i) => Math.min(Math.max(0, visibleCards.length - 1), i + 1));
    setFlipped(false);
    setShowHint(false);
  };

  return (
    <div
      className="kw-deck"
      aria-label={`Flashcard deck: ${artifact.title}`}
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goPrev();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          goNext();
        }
      }}
    >
      <div className="kw-subtoolbar">
        <div className="kw-subtoolbar-group">
          <span className="kw-badge is-grounded">
            {knownCount} / {artifact.cards.length} known ({pct}%)
          </span>
          {revisionCount > 0 && (
            <span className="kw-badge is-demo">{revisionCount} needs revision</span>
          )}
        </div>
        <div className="kw-subtoolbar-group">
          <button
            type="button"
            className="kw-mini-btn"
            aria-pressed={filter === 'revision'}
            onClick={() => {
              setFilter((f) => (f === 'all' ? 'revision' : 'all'));
              setIndex(0);
              setFlipped(false);
            }}
          >
            {filter === 'revision' ? 'Show all' : 'Study unmastered'}
          </button>
          <button type="button" className="kw-mini-btn" onClick={shuffle} title="Shuffle deck">
            <Shuffle size={12} />
            <span>Shuffle</span>
          </button>
          <button type="button" className="kw-mini-btn" onClick={resetProgress} title="Reset progress">
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div
        className="kw-progress-bar"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Deck mastery progress"
      >
        <div className="kw-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      {!current ? (
        <div className="kw-deck-complete" role="status">
          <p>All cards in this deck are marked as known.</p>
          <button type="button" className="secondary" onClick={() => setFilter('all')}>
            Review full deck
          </button>
        </div>
      ) : (
        <>
          <div className="kw-card-stage">
            <button
              type="button"
              className={`kw-flashcard ${flipped ? 'is-flipped' : ''}`}
              onClick={() => setFlipped((f) => !f)}
              aria-pressed={flipped}
              aria-label={flipped ? 'Answer side. Click to show question.' : 'Question side. Click to flip.'}
            >
              <div className="kw-flashcard-face kw-flashcard-front">
                <div className="kw-flashcard-meta">
                  <span>
                    Card {safeIndex + 1} of {visibleCards.length}
                  </span>
                  {current.tag && <span className="kw-badge">{current.tag}</span>}
                </div>
                <p className="kw-flashcard-text">{current.front}</p>
                <span className="kw-flashcard-cue">Click to reveal answer</span>
              </div>
              <div className="kw-flashcard-face kw-flashcard-back">
                <div className="kw-flashcard-meta">
                  <span>Answer</span>
                  {cardStatus[current.id] && (
                    <span className={`kw-badge ${cardStatus[current.id] === 'known' ? 'is-grounded' : 'is-demo'}`}>
                      {cardStatus[current.id] === 'known' ? 'Known' : 'Needs revision'}
                    </span>
                  )}
                </div>
                <p className="kw-flashcard-text">{current.back}</p>
                <span className="kw-flashcard-cue">Click to show question</span>
              </div>
            </button>
          </div>

          {current.hint && !flipped && (
            <div className="kw-hint-row">
              {showHint ? (
                <p className="kw-status-note">Hint: {current.hint}</p>
              ) : (
                <button type="button" className="kw-mini-btn" onClick={() => setShowHint(true)}>
                  Show hint
                </button>
              )}
            </div>
          )}

          <div className="kw-deck-controls">
            <div className="kw-subtoolbar-group">
              <button
                type="button"
                className="secondary"
                disabled={safeIndex <= 0}
                onClick={goPrev}
                aria-label="Previous card"
              >
                <ChevronLeft size={14} />
                <span>Previous</span>
              </button>
              <button
                type="button"
                className="secondary"
                disabled={safeIndex >= visibleCards.length - 1}
                onClick={goNext}
                aria-label="Next card"
              >
                <span>Next</span>
                <ChevronRight size={14} />
              </button>
            </div>
            <div className="kw-subtoolbar-group">
              <button
                type="button"
                className={`kw-mark-btn is-revision ${cardStatus[current.id] === 'revision' ? 'is-selected' : ''}`}
                onClick={() => mark('revision')}
              >
                <AlertCircle size={14} />
                <span>Needs revision</span>
              </button>
              <button
                type="button"
                className={`kw-mark-btn is-known ${cardStatus[current.id] === 'known' ? 'is-selected' : ''}`}
                onClick={() => mark('known')}
              >
                <CheckCircle2 size={14} />
                <span>Mark known</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default FlashcardDeck;
