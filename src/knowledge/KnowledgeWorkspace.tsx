import { formatDateTime } from '../lib/clock';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Bookmark, GraduationCap, Trash2 } from 'lucide-react';
import { api, nativeAvailable } from '../lib/api';
import type { KnowledgeArtifactRecord, LearningProgressRecord } from '../lib/types';
const KnowledgeArtifactBlock = lazy(() => import('./components/KnowledgeArtifactBlock'));
import './knowledge.css';

type WorkspaceTab = 'saved' | 'learning';

function language(kind: string) {
  if (kind === 'mermaid' || kind === 'openui') return kind;
  return kind === 'template' ? 'lmcode-template' : `lm-${kind}`;
}

export function KnowledgeWorkspace({ onStartInChat }: { onStartInChat: (prompt: string) => void }) {
  const [tab, setTab] = useState<WorkspaceTab>('saved');
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [savedArtifacts, setSavedArtifacts] = useState<KnowledgeArtifactRecord[]>([]);
  const [learningRows, setLearningRows] = useState<LearningProgressRecord[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingData(true);
    try {
      if (nativeAvailable && api.listKnowledgeArtifacts && api.getLearningProgress) {
        const [arts, prog] = await Promise.all([
          api.listKnowledgeArtifacts(null, true).catch(() => []),
          api.getLearningProgress(null).catch(() => []),
        ]);
        setSavedArtifacts(arts);
        setLearningRows(prog);
      } else {
        try {
          const raw = localStorage.getItem('lmcode:kw:saved-artifacts');
          setSavedArtifacts(raw ? (JSON.parse(raw) as KnowledgeArtifactRecord[]) : []);
        } catch {
          setSavedArtifacts([]);
        }
        try {
          const fallbackRows: LearningProgressRecord[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || (!k.startsWith('lmcode:kw:flashcards:') && !k.startsWith('lmcode:kw:quiz:'))) {
              continue;
            }
            let val: Record<string, unknown>;
            try {
              val = JSON.parse(localStorage.getItem(k) ?? '{}');
            } catch {
              continue;
            }
            if (!val || typeof val !== 'object') continue;
            const parts = k.split(':');
            const kind = parts[2] === 'flashcards' ? 'flashcards' : 'quiz';
            const artifactKey = typeof val.artifactKey === 'string' ? val.artifactKey : parts.slice(4).join(':') || k;
            const entries = kind === 'flashcards' ? val.status : val.answers;
            if (!entries || typeof entries !== 'object') continue;
            const values = Object.values(entries);
            fallbackRows.push({
              id: k,
              conversationId: parts[3] === 'global' ? null : parts[3],
              messageId: typeof val.messageId === 'string' ? val.messageId : null,
              artifactKey,
              kind,
              title: typeof val.title === 'string' ? val.title : artifactKey,
              state: val,
              score: typeof val.score === 'number' ? val.score : null,
              total: typeof val.total === 'number' ? val.total : values.length,
              mastered:
                typeof val.mastered === 'number' ? val.mastered : values.filter((s) => s === 'known').length,
              updatedAt: typeof val.updatedAt === 'number' ? val.updatedAt : 0,
            });
          }
          setLearningRows(fallbackRows);
        } catch {
          setLearningRows([]);
        }
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceData();
  }, [tab, loadWorkspaceData]);

  const handleDeleteSaved = async (id: string) => {
    if (nativeAvailable && api.deleteKnowledgeArtifact) {
      await api.deleteKnowledgeArtifact(id);
    } else {
      const next = savedArtifacts.filter((a) => a.id !== id);
      setSavedArtifacts(next);
      try {
        localStorage.setItem('lmcode:kw:saved-artifacts', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return;
    }
    await loadWorkspaceData();
  };

  const quizRows = learningRows.filter((r) => r.kind === 'quiz' && r.score != null);
  const deckRows = learningRows.filter((r) => r.kind === 'flashcards');
  const totalMastered = deckRows.reduce((s, r) => s + (r.mastered || 0), 0);
  const totalCards = deckRows.reduce((s, r) => s + (r.total || 0), 0);
  const avgQuizScore = quizRows.length
    ? Math.round(quizRows.reduce((s, r) => s + (r.score ?? 0), 0) / quizRows.length)
    : null;

  return (
    <div className="settings-page kw-workspace-page">
      <div className="page-heading">
        <h1>Saved visuals</h1>
        <p>Reopen visuals from chat and review your study progress.</p>
      </div>

      <div className="tabs" role="tablist" aria-label="Saved visuals sections">
        {(
          [
            ['saved', `Saved (${savedArtifacts.length})`, Bookmark],
            ['learning', `Progress (${learningRows.length})`, GraduationCap],
          ] as const
        ).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {tab === 'saved' && (
        <section className="preference-section" aria-label="Saved workspace artifacts">
          {loadingData ? (
            <p className="kw-status-note" role="status">
              Loading saved artifacts…
            </p>
          ) : savedArtifacts.length === 0 ? (
            <p className="kw-status-note">
              Use Save on a visual in chat to keep it here with its revisions.
            </p>
          ) : (
            <div className="kw-saved-list">
              {savedArtifacts.map((art) => (
                <div key={art.id}>
                  <div className="kw-saved-row">
                    <div className="kw-saved-meta">
                      <div className="kw-saved-meta-head">
                        <span className="kw-kind-tag">{art.kind}</span>
                        <strong>{art.title}</strong>
                        <span className="kw-badge">v{art.version ?? 1}</span>
                      </div>
                      <small>Updated {formatDateTime(art.updatedAt)}</small>
                    </div>
                    <div className="kw-subtoolbar-group">
                      <button
                        type="button"
                        className="secondary"
                        aria-expanded={openedId === art.id}
                        onClick={() => setOpenedId(openedId === art.id ? null : art.id)}
                      >
                        {openedId === art.id ? 'Close' : 'Open'}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          onStartInChat(
                            `Update my saved inline ${art.kind} artifact "${art.title}". Current source:\n\`\`\`${language(art.kind)}\n${art.sourceText}\n\`\`\``,
                          )
                        }
                      >
                        Continue in chat
                      </button>
                      <button
                        type="button"
                        className="kw-mini-btn"
                        aria-label={`Delete ${art.title}`}
                        onClick={() => void handleDeleteSaved(art.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  {openedId === art.id && (
                    <Suspense fallback={<p role="status">Opening…</p>}>
                      <KnowledgeArtifactBlock
                        language={language(art.kind)}
                        code={art.sourceText}
                        title={art.title}
                        conversationId={art.conversationId ?? undefined}
                      />
                    </Suspense>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'learning' && (
        <section className="preference-section" aria-label="Learning progress dashboard">
          <div className="kw-subtoolbar">
            <div className="kw-subtoolbar-group">
              <span className="kw-badge is-grounded">
                Flashcards mastered: {totalMastered} / {totalCards}
              </span>
              <span className="kw-badge">
                Quizzes completed: {quizRows.length}
                {avgQuizScore !== null ? ` · Avg score ${avgQuizScore}%` : ''}
              </span>
            </div>
          </div>

          {learningRows.length === 0 ? (
            <p className="kw-status-note">
              No saved study sessions yet. Flip flashcards or complete an interactive quiz in chat and your
              progress will persist locally across restarts.
            </p>
          ) : (
            <div className="kw-saved-list">
              {learningRows.map((row) => (
                <div key={row.id} className="kw-saved-row">
                  <div className="kw-saved-meta">
                    <div className="kw-saved-meta-head">
                      <span className="kw-kind-tag">{row.kind}</span>
                      <strong>{row.title || row.artifactKey}</strong>
                    </div>
                    <small>
                      {row.kind === 'flashcards'
                        ? `${row.mastered} of ${row.total ?? 0} cards known`
                        : row.score !== null
                          ? `Score: ${Math.round(row.score)}% (${row.mastered}/${row.total ?? 0})`
                          : 'In progress'}{' '}
                      {row.updatedAt > 0 && `· Updated ${formatDateTime(row.updatedAt)}`}
                    </small>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
