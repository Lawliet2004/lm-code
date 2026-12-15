// Genuinely interactive multi-type Quiz engine supporting:
// - Multiple Choice (mcq)
// - True / False (true_false)
// - Fill in the Blank (fill_blank)
// - Multiple Select (multi_select)
// - Matching Exercises (matching)
// Includes instant or full-quiz scoring, explanations, difficulty badges,
// retake functionality, and local SQLite persistence.

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { CheckCircle2, RotateCcw, XCircle } from 'lucide-react';
import type { QuizArtifact, QuizQuestion } from '../artifacts/schema';
import { api, nativeAvailable } from '../../lib/api';

type AnswerValue = number | boolean | string | number[] | Record<string, string>;

interface QuizState {
  answers: Record<string, AnswerValue>;
  submitted: boolean;
  level?: 'all' | QuizArtifact['difficulty'];
}

function storageKey(conversationId: string | undefined, artifactId: string) {
  return `locallm:kw:quiz:${conversationId ?? 'global'}:${artifactId}`;
}

export function evaluateQuestion(q: QuizQuestion, answer: AnswerValue | undefined): boolean {
  if (answer === undefined) return false;
  switch (q.type) {
    case 'mcq':
      return answer === q.answer;
    case 'true_false':
      return answer === q.answer;
    case 'fill_blank': {
      if (typeof answer !== 'string') return false;
      const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
      const accepted = [q.answer, ...(q.acceptableAnswers ?? [])].map(norm);
      return accepted.includes(norm(answer));
    }
    case 'multi_select': {
      if (!Array.isArray(answer)) return false;
      const expected = [...q.answer].sort((a, b) => a - b);
      const got = [...new Set(answer)].sort((a, b) => a - b);
      return expected.length === got.length && expected.every((v, i) => v === got[i]);
    }
    case 'matching': {
      if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return false;
      const map = answer as Record<string, string>;
      return q.pairs.every((pair) => map[pair.left] === pair.right);
    }
  }
}

const QUESTION_TYPE_LABELS: Record<QuizQuestion['type'], string> = {
  mcq: 'Multiple choice',
  true_false: 'True / False',
  fill_blank: 'Fill in blank',
  multi_select: 'Multi-select',
  matching: 'Matching',
};

export interface QuizEngineProps {
  artifact: QuizArtifact;
  conversationId?: string;
  messageId?: string;
}

export function QuizEngine({ artifact, conversationId, messageId }: QuizEngineProps) {
  const instanceId = useId();
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | 'beginner' | 'intermediate' | 'advanced'>('all');
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>(() => {
    try {
      const raw = localStorage.getItem(storageKey(conversationId, artifact.id));
      if (raw) {
        const parsed = JSON.parse(raw) as QuizState;
        if (parsed?.answers) return parsed.answers;
      }
    } catch {
      /* ignore */
    }
    return {};
  });
  const [submitted, setSubmitted] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(storageKey(conversationId, artifact.id));
      if (raw) return Boolean((JSON.parse(raw) as QuizState).submitted);
    } catch {
      /* ignore */
    }
    return false;
  });

  // Reload saved progress when artifact or conversation changes.
  useEffect(() => {
    setDifficultyFilter('all');
    try {
      const raw = localStorage.getItem(storageKey(conversationId, artifact.id));
      if (raw) {
        const parsed = JSON.parse(raw) as QuizState;
        setAnswers(parsed?.answers && typeof parsed.answers === 'object' ? parsed.answers : {});
        setSubmitted(Boolean(parsed?.submitted));
        setDifficultyFilter(parsed.level ?? 'all');
        return;
      }
    } catch {
      /* ignore */
    }
    setAnswers({});
    setSubmitted(false);
  }, [artifact.id, conversationId]);

  useEffect(() => {
    if (!nativeAvailable || !api.getLearningProgress) return;
    let cancelled = false;
    void api
      .getLearningProgress(conversationId ?? null)
      .then((rows) => {
        if (cancelled) return;
        const match = rows.find((r) => r.artifactKey === artifact.id && r.kind === 'quiz');
        if (match?.state && typeof match.state === 'object') {
          const st = match.state as Partial<QuizState>;
          if (st.answers && typeof st.answers === 'object') setAnswers(st.answers);
          setDifficultyFilter(st.level ?? 'all');
          if (typeof st.submitted === 'boolean') setSubmitted(st.submitted);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [artifact.id, conversationId]);

  const visibleQuestions = useMemo(() => {
    if (difficultyFilter === 'all') return artifact.questions;
    const filtered = artifact.questions.filter(
      (q) => (q.difficulty ?? artifact.difficulty) === difficultyFilter,
    );
    return filtered.length ? filtered : artifact.questions;
  }, [artifact.difficulty, artifact.questions, difficultyFilter]);

  const hasMixedDifficulty = useMemo(
    () => new Set(artifact.questions.map((q) => q.difficulty ?? artifact.difficulty)).size > 1,
    [artifact.difficulty, artifact.questions],
  );

  const persist = useCallback(
    (nextAnswers: Record<string, AnswerValue>, nextSubmitted: boolean) => {
      const correct = visibleQuestions.filter(q => evaluateQuestion(q, nextAnswers[q.id])).length;
      const total = visibleQuestions.length;
      const score = nextSubmitted && total ? Number(((correct / total) * 100).toFixed(1)) : null;
      const mastered = nextSubmitted ? correct : 0;
      const state = { answers: nextAnswers, submitted: nextSubmitted, level: difficultyFilter };
      try {
        localStorage.setItem(
          storageKey(conversationId, artifact.id),
          JSON.stringify({ ...state, title: artifact.title, total, score, mastered, updatedAt: Date.now() }),
        );
      } catch {
        /* Native progress can still be saved. */
      }
      if (nativeAvailable && api.saveLearningProgress) {
        void api
          .saveLearningProgress({
            conversationId: conversationId ?? null,
            messageId: messageId ?? null,
            artifactKey: artifact.id,
            kind: 'quiz',
            title: artifact.title,
            state,
            score,
            total,
            mastered,
          })
          .catch(() => {});
      }
    },
    [artifact.id, visibleQuestions, difficultyFilter, artifact.title, conversationId, messageId],
  );

  const setAnswer = (qid: string, value: AnswerValue) => {
    if (submitted) return;
    const next = { ...answers, [qid]: value };
    setAnswers(next);
    persist(next, false);
  };

  const handleSubmit = () => {
    setSubmitted(true);
    persist(answers, true);
  };

  const handleRetake = () => {
    setAnswers({});
    setSubmitted(false);
    persist({}, false);
  };

  const correctCount = visibleQuestions.filter((q) => evaluateQuestion(q, answers[q.id])).length;
  const answeredCount = visibleQuestions.filter((q) => {
    const a = answers[q.id];
    if (a === undefined) return false;
    if (typeof a === 'string') return a.trim().length > 0;
    if (Array.isArray(a)) return a.length > 0;
    if (typeof a === 'object') {
      return Object.values(a).some((v) => typeof v === 'string' && v.trim().length > 0);
    }
    return true;
  }).length;
  const pct = visibleQuestions.length ? Math.round((correctCount / visibleQuestions.length) * 100) : 0;

  return (
    <div className="kw-quiz" aria-label={`Interactive quiz: ${artifact.title}`}>
      <div className="kw-subtoolbar">
        <div className="kw-subtoolbar-group">
          <span className="kw-badge">{artifact.difficulty}</span>
          <span className="kw-badge">
            {visibleQuestions.length} question{visibleQuestions.length === 1 ? '' : 's'}
          </span>
          {submitted && (
            <span className={`kw-badge ${pct >= 70 ? 'is-grounded' : 'is-demo'}`} role="status">
              Score: {correctCount} / {visibleQuestions.length} ({pct}%)
            </span>
          )}
        </div>
        <div className="kw-subtoolbar-group">
          {hasMixedDifficulty && (
            <select
              aria-label="Filter quiz difficulty"
              disabled={submitted}
              value={difficultyFilter}
              onChange={(e) =>
                setDifficultyFilter(
                  e.target.value as 'all' | 'beginner' | 'intermediate' | 'advanced',
                )
              }
            >
              <option value="all">All levels</option>
              <option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option>
              <option value="advanced">Advanced</option>
            </select>
          )}
          <button type="button" className="kw-mini-btn" onClick={handleRetake}>
            <RotateCcw size={12} />
            <span>Retake</span>
          </button>
        </div>
      </div>

      <ol className="kw-quiz-list">
        {visibleQuestions.map((q, idx) => {
          const val = answers[q.id];
          const isCorrect = submitted ? evaluateQuestion(q, val) : null;
          return (
            <li
              key={`${q.id}-${idx}`}
              className={`kw-quiz-item ${submitted ? (isCorrect ? 'is-correct' : 'is-wrong') : ''}`}
            >
              <div className="kw-quiz-prompt-row">
                <span className="kw-quiz-num">{idx + 1}.</span>
                <p className="kw-quiz-prompt">{q.prompt}</p>
                <span className="kw-quiz-kind-pill">{QUESTION_TYPE_LABELS[q.type]}</span>
              </div>

              {q.type === 'mcq' && (
                <div className="kw-quiz-options" role="radiogroup" aria-label={q.prompt}>
                  {q.options.map((opt, optIdx) => {
                    const selected = val === optIdx;
                    const wrongChoice = submitted && selected && optIdx !== q.answer;
                    return (
                      <label
                        key={optIdx}
                        className={`kw-quiz-option ${selected ? 'is-selected' : ''} ${
                          submitted && optIdx === q.answer ? 'is-answer' : ''
                        } ${wrongChoice ? 'is-wrong-choice' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`${instanceId}-${q.id}`}
                          disabled={submitted}
                          checked={selected}
                          onChange={() => setAnswer(q.id, optIdx)}
                        />
                        <span
                          className="kw-option-letter"
                          data-letter={String.fromCharCode(65 + optIdx)}
                          aria-hidden="true"
                        />
                        <span className="kw-option-text">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.type === 'true_false' && (
                <div className="kw-quiz-tf" role="radiogroup" aria-label={q.prompt}>
                  {[true, false].map((choice) => {
                    const selected = val === choice;
                    const wrongChoice = submitted && selected && q.answer !== choice;
                    return (
                      <button
                        key={String(choice)}
                        type="button"
                        disabled={submitted}
                        aria-pressed={selected}
                        className={`kw-tf-btn ${selected ? 'is-selected' : ''} ${
                          submitted && q.answer === choice ? 'is-answer' : ''
                        } ${wrongChoice ? 'is-wrong-choice' : ''}`}
                        onClick={() => setAnswer(q.id, choice)}
                      >
                        {choice ? 'True' : 'False'}
                      </button>
                    );
                  })}
                </div>
              )}

              {q.type === 'fill_blank' && (
                <div className="kw-quiz-blank">
                  <input
                    type="text"
                    disabled={submitted}
                    aria-label={`Answer for question ${idx + 1}`}
                    placeholder="Type your answer…"
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => setAnswer(q.id, e.target.value)}
                  />
                  {submitted && !isCorrect && (
                    <span className="kw-expected-answer">Expected: {q.answer}</span>
                  )}
                </div>
              )}

              {q.type === 'multi_select' && (
                <div className="kw-quiz-options">
                  {q.options.map((opt, optIdx) => {
                    const selectedList = Array.isArray(val) ? val : [];
                    const checked = selectedList.includes(optIdx);
                    const wrongChoice = submitted && checked && !q.answer.includes(optIdx);
                    return (
                      <label
                        key={optIdx}
                        className={`kw-quiz-option ${checked ? 'is-selected' : ''} ${
                          submitted && q.answer.includes(optIdx) ? 'is-answer' : ''
                        } ${wrongChoice ? 'is-wrong-choice' : ''}`}
                      >
                        <input
                          type="checkbox"
                          disabled={submitted}
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...selectedList, optIdx]
                              : selectedList.filter((n) => n !== optIdx);
                            setAnswer(q.id, next);
                          }}
                        />
                        <span
                          className="kw-option-letter"
                          data-letter={String.fromCharCode(65 + optIdx)}
                          aria-hidden="true"
                        />
                        <span className="kw-option-text">{opt}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.type === 'matching' && (
                <MatchingControl
                  question={q}
                  value={val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, string>) : {}}
                  disabled={submitted}
                  submitted={submitted}
                  onChange={(next) => setAnswer(q.id, next)}
                />
              )}

              {submitted && (
                <div className={`kw-quiz-feedback ${isCorrect ? 'is-correct' : 'is-wrong'}`} role="status">
                  {isCorrect ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  <span>
                    <strong>{isCorrect ? 'Correct.' : 'Incorrect.'}</strong>{' '}
                    {q.explanation || (q.type === 'matching' ? 'Check each pair above.' : '')}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <div className="kw-quiz-footer">
        <span className="kw-status-note">
          Answered {answeredCount} of {visibleQuestions.length}
        </span>
        {!submitted ? (
          <button
            type="button"
            className="primary"
            disabled={answeredCount === 0}
            onClick={handleSubmit}
          >
            Check answers
          </button>
        ) : (
          <button type="button" className="secondary" onClick={handleRetake}>
            Retake quiz
          </button>
        )}
      </div>
    </div>
  );
}

function MatchingControl({
  question,
  value,
  disabled,
  submitted,
  onChange,
}: {
  question: Extract<QuizQuestion, { type: 'matching' }>;
  value: Record<string, string>;
  disabled: boolean;
  submitted: boolean;
  onChange: (next: Record<string, string>) => void;
}) {
  // Deterministic non-identity ordering of right-hand choices.
  const rightChoices = useMemo(() => {
    const list = Array.from(new Set(question.pairs.map((p) => p.right)));
    return [...list].sort((a, b) => a.localeCompare(b));
  }, [question.pairs]);

  return (
    <div className="kw-matching-grid">
      {question.pairs.map((pair, pairIdx) => {
        const chosen = value[pair.left] ?? '';
        const pairCorrect = submitted && chosen.trim().toLowerCase() === pair.right.trim().toLowerCase();
        const pairWrong = submitted && !pairCorrect;
        return (
          <div
            key={`${pair.left}-${pairIdx}`}
            className={`kw-matching-row ${pairCorrect ? 'is-correct' : ''} ${pairWrong ? 'is-wrong' : ''}`}
          >
            <span className="kw-matching-left">{pair.left}</span>
            <select
              aria-label={`Match for ${pair.left}`}
              disabled={disabled}
              value={chosen}
              onChange={(e) => onChange({ ...value, [pair.left]: e.target.value })}
            >
              <option value="">Choose match…</option>
              {rightChoices.map((choice) => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))}
            </select>
            {pairWrong && (
              <span className="kw-expected-answer">Expected: {pair.right}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default QuizEngine;
