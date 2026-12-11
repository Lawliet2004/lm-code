// Dedicated Knowledge Work section accessible from Settings and the left dock.
// Houses:
// 1. Work Mode switch (Software Engineering <-> Knowledge Work) + 6 Domain Profiles
// 2. Smart Templates Gallery (34 built-in + custom templates across HR, Research,
//    Education, Business, Productivity, Documentation) with live inline preview & "Fill in chat"
// 3. Saved Artifacts & Revision History browser
// 4. Learning Progress Dashboard (Flashcard mastery + Quiz scores)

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
import type {
  KnowledgeArtifactRecord,
  LearningProgressRecord,
} from '../lib/types';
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
import './knowledge.css';

type WorkspaceTab = 'overview' | 'templates' | 'saved' | 'learning';

export interface KnowledgeWorkspaceProps {
  conversationId?: string | null;
  onStartInChat: (prompt: string) => void;
}

export function KnowledgeWorkspace({
  conversationId = null,
  onStartInChat,
}: KnowledgeWorkspaceProps) {
  const { settings, saving, setMode, setProfile } = useWorkMode(conversationId);
  const [tab, setTab] = useState<WorkspaceTab>('overview');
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
            const val = JSON.parse(localStorage.getItem(k) ?? '{}') as Record<string, unknown>;
            const parts = k.split(':');
            const kind = parts[2] === 'flashcards' ? 'flashcards' : 'quiz';
            const artifactKey = parts.slice(4).join(':') || k;
            if (kind === 'flashcards' && val.status && typeof val.status === 'object') {
              const entries = Object.values(val.status as Record<string, string>);
              fallbackRows.push({
                id: k,
                conversationId: parts[3] === 'global' ? null : parts[3],
                messageId: null,
                artifactKey,
                kind,
                title: artifactKey,
                state: val,
                score: entries.length
                  ? Math.round((entries.filter((s) => s === 'known').length / entries.length) * 100)
                  : null,
                total: entries.length,
                mastered: entries.filter((s) => s === 'known').length,
                updatedAt: Date.now(),
              });
            } else if (kind === 'quiz' && val.answers && typeof val.answers === 'object') {
              const answered = Object.keys(val.answers as Record<string, unknown>).length;
              fallbackRows.push({
                id: k,
                conversationId: parts[3] === 'global' ? null : parts[3],
                messageId: null,
                artifactKey,
                kind,
                title: artifactKey,
                state: val,
                score: val.submitted ? 100 : null,
                total: answered,
                mastered: val.submitted ? answered : 0,
                updatedAt: Date.now(),
              });
            }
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
    });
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

  const launchTemplateInChat = async (tpl: SmartTemplateDefinition) => {
    if (settings.effectiveMode !== 'knowledge_work') {
      await setMode('knowledge_work', tpl.domainProfile);
    } else if (settings.effectiveProfile !== tpl.domainProfile) {
      await setProfile(tpl.domainProfile);
    }
    onStartInChat(tpl.aiPromptStarter);
  };

  const openBlankSketch = async () => {
    if (settings.effectiveMode !== 'knowledge_work') {
      await setMode('knowledge_work', settings.effectiveProfile);
    }
    onStartInChat(
      'Create a blank freeform sketch workspace using a `locallm-sketch` block titled "Concept Whiteboard" so I can draw and annotate ideas.',
    );
  };

  const quizRows = learningRows.filter((r) => r.kind === 'quiz');
  const deckRows = learningRows.filter((r) => r.kind === 'flashcards');
  const totalMastered = deckRows.reduce((s, r) => s + (r.mastered || 0), 0);
  const totalCards = deckRows.reduce((s, r) => s + (r.total || 0), 0);
  const avgQuizScore = quizRows.length
    ? Math.round(
        quizRows.reduce((s, r) => s + (r.score ?? 0), 0) / quizRows.length,
      )
    : null;

  return (
    <div className="settings-page kw-workspace-page">
      <div className="page-heading">
        <h1>Knowledge Work</h1>
        <p>
          Configure work mode and domain profiles, browse smart templates, and review saved visual artifacts and study progress.
        </p>
      </div>

      <div className="tabs" role="tablist" aria-label="Knowledge Work sections">
        {(
          [
            ['overview', 'Mode & Profiles', BookOpen],
            ['templates', `Templates (${SMART_TEMPLATES.length})`, LayoutTemplate],
            ['saved', `Saved Artifacts (${savedArtifacts.length})`, Bookmark],
            ['learning', `Learning Progress (${learningRows.length})`, GraduationCap],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <>
          <section className="preference-section" aria-labelledby="kw-mode-heading">
            <div className="preference-section-heading">
              <h2 id="kw-mode-heading">Active work mode</h2>
            </div>
            <div className="preference-group">
              <WorkModeToggle conversationId={conversationId} />
            </div>
          </section>

          <section className="preference-section" aria-labelledby="kw-profiles-heading">
            <div className="preference-section-heading">
              <h2 id="kw-profiles-heading">Knowledge Work domain profiles</h2>
            </div>
            <p className="section-description">
              Choose a domain profile to tailor system instructions, visual defaults, and recommended templates.
            </p>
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
          </section>

          <section className="preference-section" aria-labelledby="kw-shortcuts-heading">
            <div className="preference-section-heading">
              <h2 id="kw-shortcuts-heading">Inline chat visual shortcuts</h2>
            </div>
            <p className="section-description">
              Ask naturally in chat or click any shortcut to pre-fill a request. All diagrams, charts, quizzes, and templates render directly inside your conversation.
            </p>
            <div className="kw-template-grid">
              {KNOWLEDGE_SLASH_COMMANDS.map((cmd) => (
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
                      onClick={() => {
                        void setMode('knowledge_work', settings.effectiveProfile);
                        onStartInChat(cmd.placeholder);
                      }}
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
                  <p>Open a local, offline Excalidraw canvas inside chat to draw and annotate diagrams.</p>
                </div>
                <div className="kw-template-card-actions">
                  <button type="button" className="secondary" onClick={() => void openBlankSketch()}>
                    <PenTool size={13} />
                    <span>Open whiteboard</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {tab === 'templates' && (
        <section className="preference-section" aria-label="Smart Templates gallery">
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
            <label className="settings-search" style={{ minWidth: 210 }}>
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

          {previewTemplate && (
            <div className="kw-template-preview-pane">
              <div className="kw-subtoolbar">
                <strong>Editing template: {previewTemplate.title}</strong>
                <div className="kw-subtoolbar-group">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void launchTemplateInChat(previewTemplate)}
                  >
                    <MessageSquarePlus size={13} />
                    <span>Fill with AI in chat</span>
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setPreviewTemplate(null)}
                  >
                    Close preview
                  </button>
                </div>
              </div>
              <Suspense fallback={<div className="kw-loading-box" role="status">Loading template preview…</div>}>
                <KnowledgeArtifactBlock
                  key={previewTemplate.id}
                  language="locallm-template"
                  code={JSON.stringify(previewTemplate.artifact, null, 2)}
                  title={previewTemplate.title}
                  conversationId={conversationId ?? undefined}
                />
              </Suspense>
            </div>
          )}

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
                    className="primary"
                    onClick={() => void launchTemplateInChat(item)}
                  >
                    <Sparkles size={12} />
                    <span>Fill with AI</span>
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setPreviewTemplate(item)}
                  >
                    <span>Preview &amp; edit</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
          {filteredTemplates.length === 0 && (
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
              No saved artifacts yet. Click Save on any diagram, chart, quiz, flashcard deck, or template inside a chat message to keep it here with revision history.
            </p>
          ) : (
            <div className="kw-saved-list">
              {savedArtifacts.map((art) => (
                <div key={art.id} className="kw-saved-row">
                  <div className="kw-saved-meta">
                    <div className="kw-saved-meta-head">
                      <span className="kw-kind-tag">{art.kind}</span>
                      <strong>{art.title}</strong>
                      <span className="kw-badge">v{art.version ?? 1}</span>
                    </div>
                    <small>
                      Updated {new Date(art.updatedAt).toLocaleString()}
                    </small>
                  </div>
                  <div className="kw-subtoolbar-group">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        onStartInChat(
                          `Continue working on my saved ${art.kind} artifact "${art.title}" (id: "${art.groupKey}"). Current source:\n\`\`\`${art.kind === 'mermaid' ? 'mermaid' : `locallm-${art.kind}`}\n${art.sourceText.slice(0, 4000)}\n\`\`\``,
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
              No saved study sessions yet. Flip flashcards or complete an interactive quiz in chat and your progress will persist locally across restarts.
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
                      · Updated {new Date(row.updatedAt).toLocaleString()}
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
