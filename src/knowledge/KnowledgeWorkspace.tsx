import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Bookmark,
  GraduationCap,
  LayoutTemplate,
  MessageSquarePlus,
  PenTool,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api, nativeAvailable } from '../lib/api';
import type { KnowledgeArtifactRecord, LearningProgressRecord } from '../lib/types';
import { useWorkMode } from './hooks/useWorkMode';
import { DOMAIN_PROFILES, WorkModeToggle } from './components/WorkModeToggle';
import {
  SMART_TEMPLATES,
  TEMPLATE_CATEGORIES,
  type SmartTemplateDefinition,
  type TemplateCategory,
} from './templates/catalog';
const KnowledgeArtifactBlock = lazy(() => import('./components/KnowledgeArtifactBlock'));
import { KNOWLEDGE_SLASH_COMMANDS } from './artifacts/slashCommands';
import { templateToMarkdown } from './artifacts/export';
import { STUDY_TOOLS } from './templates/study';
import type { TemplateArtifact } from './artifacts/schema';
import './knowledge.css';

type WorkspaceTab = 'overview' | 'templates' | 'saved' | 'learning';

export interface KnowledgeWorkspaceProps {
  conversationId?: string | null;
  onStartInChat: (prompt: string) => void;
}

export function KnowledgeWorkspace({ conversationId = null, onStartInChat }: KnowledgeWorkspaceProps) {
  const { settings, saving, error, setMode } = useWorkMode(conversationId);
  const [tab, setTab] = useState<WorkspaceTab>('overview');
  const [tool, setTool] = useState<(typeof STUDY_TOOLS)[number]>(STUDY_TOOLS[0]);
  const [topic, setTopic] = useState('');
  const [instructions, setInstructions] = useState('');
  const [showExample, setShowExample] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, TemplateArtifact | null>>({});
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [category, setCategory] = useState<'All' | TemplateCategory>('All');
  const [query, setQuery] = useState('');
  const [previewTemplate, setPreviewTemplate] = useState<SmartTemplateDefinition | null>(null);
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
          const raw = localStorage.getItem('locallm:kw:saved-artifacts');
          setSavedArtifacts(raw ? (JSON.parse(raw) as KnowledgeArtifactRecord[]) : []);
        } catch {
          setSavedArtifacts([]);
        }
        try {
          const fallbackRows: LearningProgressRecord[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || (!k.startsWith('locallm:kw:flashcards:') && !k.startsWith('locallm:kw:quiz:'))) {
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
            const artifactKey = parts.slice(4).join(':') || k;
            const entries = kind === 'flashcards' ? val.status : val.answers;
            if (!entries || typeof entries !== 'object') continue;
            const values = Object.values(entries);
            fallbackRows.push({
              id: k,
              conversationId: parts[3] === 'global' ? null : parts[3],
              messageId: null,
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
    if (tab === 'saved' || tab === 'learning' || tab === 'overview') {
      void loadWorkspaceData();
    }
  }, [tab, loadWorkspaceData]);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SMART_TEMPLATES.filter((t) => {
      if (category !== 'All' && t.category !== category) return false;
      if (!q) return true;
      return `${t.title} ${t.description} ${t.category}`.toLowerCase().includes(q);
    }).sort(
      (a, b) =>
        Number(b.domainProfile === 'research_learning') - Number(a.domainProfile === 'research_learning'),
    );
  }, [category, query]);

  const handleDeleteSaved = async (id: string) => {
    if (nativeAvailable && api.deleteKnowledgeArtifact) {
      await api.deleteKnowledgeArtifact(id);
    } else {
      const next = savedArtifacts.filter((a) => a.id !== id);
      setSavedArtifacts(next);
      try {
        localStorage.setItem('locallm:kw:saved-artifacts', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return;
    }
    await loadWorkspaceData();
  };

  const startChat = async (prompt: string, profile = settings.effectiveProfile) => {
    if (saving) return;
    if (settings.effectiveMode !== 'knowledge_work' || settings.effectiveProfile !== profile) {
      if (!(await setMode('knowledge_work', profile))) return;
    }
    onStartInChat(prompt);
  };

  const launchTemplateInChat = (tpl: SmartTemplateDefinition) => {
    const draft = drafts[tpl.id];
    if (draft === null) return;
    const spec = draft ?? tpl.artifact;
    const format = tpl.aiPromptStarter.startsWith('/template')
      ? `Use an editable ${spec.templateKind} template. Keep the structure and filled values. Ask for missing facts.`
      : 'Use these study preferences. Ask for the topic if missing.';
    const outline = templateToMarkdown({
      ...spec,
      summary: spec.summary?.startsWith('Tip:') ? undefined : spec.summary,
    });
    return startChat(
      `${tpl.aiPromptStarter.trim()} ${instructions.trim()}\n${format}\n\n${outline}`,
      tpl.domainProfile,
    );
  };

  const openBlankSketch = () =>
    startChat(
      'Create a blank freeform sketch workspace using a `locallm-sketch` block titled "Concept Whiteboard" so I can draw and annotate ideas.',
    );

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
        <h1>Knowledge Work</h1>
        <p>Explore a topic, practice what you learned or organize research.</p>
      </div>

      <div className="tabs" role="tablist" aria-label="Knowledge Work sections">
        {(
          [
            ['overview', 'Study tools', BookOpen],
            ['templates', `Templates (${SMART_TEMPLATES.length})`, LayoutTemplate],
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

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {tab === 'overview' && (
        <>
          <section className="preference-section" aria-label="Create a study activity">
            <div className="kw-category-pills" role="group" aria-label="Study format">
              {STUDY_TOOLS.map((item) => (
                <button
                  type="button"
                  key={item.command}
                  className="kw-mini-btn"
                  aria-pressed={tool === item}
                  onClick={() => setTool(item)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <label className="kw-template-field">
              <span>{tool.command === '/chart' ? 'Data to plot' : 'What are you studying?'}</span>
              <textarea
                rows={2}
                className="kw-template-textarea"
                value={topic}
                placeholder={tool.topic}
                onChange={(e) => setTopic(e.target.value)}
              />
            </label>
            <div className="kw-subtoolbar-group">
              <button
                type="button"
                className="primary"
                disabled={saving}
                onClick={() =>
                  void startChat(
                    `${tool.command} ${tool.request} ${topic.trim() || tool.topic}. Use a fenced ${tool.language} block in this chat.`,
                    'research_learning',
                  )
                }
              >
                <MessageSquarePlus size={14} /> Draft in chat
              </button>
              <button
                type="button"
                className="secondary"
                aria-expanded={showExample}
                onClick={() => setShowExample((value) => !value)}
              >
                {showExample ? 'Hide example' : 'Try example'}
              </button>
            </div>
            <p className="kw-status-note">
              Drafting turns on Knowledge Work for research and learning. You can edit before sending.
            </p>
            {showExample && (
              <Suspense fallback={<p role="status">Loading example…</p>}>
                <KnowledgeArtifactBlock key={tool.command} language={tool.language} code={tool.example} />
              </Suspense>
            )}
          </section>
          <div className="preference-group">
            <WorkModeToggle conversationId={conversationId} disabled={saving} />
          </div>
          <details className="kw-options" open={settings.effectiveMode === 'knowledge_work'}>
            <summary>
              Focus area · {DOMAIN_PROFILES.find((p) => p.id === settings.effectiveProfile)?.label}
            </summary>
            <div className="kw-profile-grid" role="group" aria-label="Domain profiles">
              {DOMAIN_PROFILES.map((profile) => {
                const selected = settings.effectiveProfile === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    className="kw-profile-card"
                    disabled={saving}
                    aria-pressed={selected}
                    onClick={() => void setMode('knowledge_work', profile.id)}
                  >
                    <strong>{profile.label}</strong>
                    <small>{profile.description}</small>
                  </button>
                );
              })}
            </div>
          </details>
          <details className="kw-options">
            <summary>More tools and chat shortcuts</summary>
            <div className="kw-template-grid">
              {KNOWLEDGE_SLASH_COMMANDS.filter(
                (cmd) => !STUDY_TOOLS.some((item) => item.command === cmd.command),
              ).map((cmd) => (
                <div key={cmd.command} className="kw-template-card">
                  <div>
                    <div className="kw-template-card-head">
                      <strong>{cmd.label}</strong>
                      <code className="kw-slash-cmd">{cmd.command}</code>
                    </div>
                    <p>{cmd.description}</p>
                  </div>
                  <div className="kw-template-card-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving}
                      onClick={() => void startChat(cmd.placeholder)}
                    >
                      <Sparkles size={13} />
                      <span>Try in chat</span>
                    </button>
                  </div>
                </div>
              ))}
              <div className="kw-template-card">
                <div>
                  <div className="kw-template-card-head">
                    <strong>Freeform Whiteboard</strong>
                    <span className="kw-badge">Excalidraw</span>
                  </div>
                  <p>Ask for a blank canvas to draw and annotate ideas.</p>
                </div>
                <div className="kw-template-card-actions">
                  <button type="button" className="secondary" onClick={() => void openBlankSketch()}>
                    <PenTool size={13} />
                    <span>Request whiteboard</span>
                  </button>
                </div>
              </div>
            </div>
          </details>
        </>
      )}

      {tab === 'templates' && (
        <section className="preference-section" aria-label="Smart Templates gallery">
          {!previewTemplate && (
            <div className="kw-gallery-toolbar">
              <div className="kw-category-pills" role="group" aria-label="Filter template category">
                {(['All', ...TEMPLATE_CATEGORIES] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className="kw-mini-btn"
                    aria-pressed={category === cat}
                    onClick={() => setCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <label className="settings-search">
                <Search size={15} />
                <input
                  type="search"
                  aria-label="Search templates"
                  placeholder="Search templates…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
            </div>
          )}
          {!previewTemplate && (
            <label className="kw-template-field">
              <span>Topic or instructions</span>
              <textarea
                rows={2}
                className="kw-template-textarea"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Describe what you want to create…"
              />
            </label>
          )}

          {previewTemplate && (
            <div className="kw-template-preview-pane">
              <div className="kw-subtoolbar">
                <strong>Editing template: {previewTemplate.title}</strong>
                <div className="kw-subtoolbar-group">
                  <button
                    type="button"
                    className="primary"
                    disabled={saving || drafts[previewTemplate.id] === null}
                    onClick={() => void launchTemplateInChat(previewTemplate)}
                  >
                    <MessageSquarePlus size={13} />
                    <span>Fill with AI in chat</span>
                  </button>
                  <button type="button" className="secondary" onClick={() => setPreviewTemplate(null)}>
                    Close preview
                  </button>
                </div>
              </div>
              <Suspense
                fallback={
                  <div className="kw-loading-box" role="status">
                    Loading template preview…
                  </div>
                }
              >
                <KnowledgeArtifactBlock
                  key={previewTemplate.id}
                  language="locallm-template"
                  code={JSON.stringify(previewTemplate.artifact, null, 2)}
                  onArtifactChange={(next) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [previewTemplate.id]: next?.kind === 'template' ? next : null,
                    }))
                  }
                  title={previewTemplate.title}
                  conversationId={conversationId ?? undefined}
                />
              </Suspense>
            </div>
          )}

          {!previewTemplate && (
            <div className="kw-template-grid">
              {filteredTemplates.map((item) => (
                <div key={item.id} className="kw-template-card">
                  <div>
                    <div className="kw-template-card-head">
                      <strong>{item.title}</strong>
                      <span className="kw-badge">{item.category}</span>
                    </div>
                    <p>{item.description}</p>
                  </div>
                  <div className="kw-template-card-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving || drafts[item.id] === null}
                      onClick={() => void launchTemplateInChat(item)}
                    >
                      <Sparkles size={12} />
                      <span>Fill with AI</span>
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={(event) => {
                        event.currentTarget.closest('section')?.scrollIntoView?.({ block: 'start' });
                        setPreviewTemplate({ ...item, artifact: drafts[item.id] ?? item.artifact });
                      }}
                    >
                      <span>Preview &amp; edit</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {!previewTemplate && filteredTemplates.length === 0 && (
            <p className="kw-status-note" role="status">
              No templates match “{query}”.
            </p>
          )}
        </section>
      )}

      {tab === 'saved' && (
        <section className="preference-section" aria-label="Saved workspace artifacts">
          {loadingData ? (
            <p className="kw-status-note" role="status">
              Loading saved artifacts…
            </p>
          ) : savedArtifacts.length === 0 ? (
            <p className="kw-status-note">
              No saved artifacts yet. Click Save on any diagram, chart, quiz, flashcard deck, or template
              inside a chat message to keep it here with revision history.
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
                      <small>Updated {new Date(art.updatedAt).toLocaleString()}</small>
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
                        disabled={saving}
                        onClick={() =>
                          void startChat(
                            `Continue working on my saved ${art.kind} artifact "${art.title}". Current source:\n\`\`\`${art.kind === 'mermaid' ? 'mermaid' : `locallm-${art.kind}`}\n${art.sourceText}\n\`\`\``,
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
                        language={art.kind === 'mermaid' ? 'mermaid' : `locallm-${art.kind}`}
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
                      {row.updatedAt > 0 && `· Updated ${new Date(row.updatedAt).toLocaleString()}`}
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
