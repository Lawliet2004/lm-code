// Lazy-loaded orchestrator mapping any inline visual block inside chat
// or CanvasPanel to its validated engine wrapped in ArtifactCard with live
// streaming placeholders, local repair, SQLite saving, and AI modification prompts.

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { api, nativeAvailable } from '../../lib/api';
import { parseKnowledgeFence, knowledgeKindForLanguage } from '../artifacts/parser';
import type { KnowledgeArtifactSpec } from '../artifacts/schema';
import { ArtifactCard } from './ArtifactCard';
import '../knowledge.css';

type KnowledgeArtifactKind = KnowledgeArtifactSpec['kind'];

const InteractiveVisual = lazy(() => import('../engines/InteractiveVisual'));
const MermaidDiagram = lazy(() => import('../engines/MermaidDiagram'));
const EChartArtifact = lazy(() => import('../engines/EChartArtifact'));
const FlowGraphArtifact = lazy(() => import('../engines/FlowGraphArtifact'));
const ExcalidrawArtifact = lazy(() => import('../engines/ExcalidrawArtifact'));
const FlashcardDeck = lazy(() => import('../engines/FlashcardDeck'));
const QuizEngine = lazy(() => import('../engines/QuizEngine'));
const SimulationEngine = lazy(() => import('../engines/SimulationEngine'));
const TemplateArtifactView = lazy(() => import('../engines/TemplateArtifact'));

export interface KnowledgeArtifactBlockProps {
  language: string;
  code: string;
  title?: string;
  streaming?: boolean;
  expanded?: boolean;
  conversationId?: string;
  messageId?: string;
  onFollowUp?: (text: string) => void;
  onOpenCanvas?: () => void;
  onArtifactChange?: (artifact: KnowledgeArtifactSpec | null) => void;
}

const STREAM_LABELS: Record<string, string> = {
  visual: 'Preparing interactive visual…',
  mermaid: 'Building diagram…',
  chart: 'Building interactive chart…',
  flow: 'Laying out interactive graph…',
  flashcards: 'Preparing flashcard deck…',
  quiz: 'Preparing interactive quiz…',
  template: 'Building editable template…',
  simulation: 'Preparing simulation…',
  sketch: 'Preparing whiteboard…',
};

const KIND_LABELS: Record<KnowledgeArtifactKind, string> = {
  visual: 'Visual',
  mermaid: 'Diagram',
  chart: 'Chart',
  flow: 'Interactive graph',
  flashcards: 'Flashcards',
  quiz: 'Quiz',
  template: 'Template',
  simulation: 'Simulation',
  sketch: 'Whiteboard',
};

function extractStreamingTitle(raw: string): string | undefined {
  const jsonTitle = raw.match(/"title"\s*:\s*"([^"\\\n]{2,90})"/);
  if (jsonTitle?.[1]) return jsonTitle[1].trim();
  const mmdTitle = raw.match(/^\s*(?:%%|accTitle\s*:|title)\s+([^\n]{2,90})/im);
  if (mmdTitle?.[1]) return mmdTitle[1].trim();
  return undefined;
}

export function KnowledgeArtifactBlock({
  language,
  code,
  title,
  streaming = false,
  expanded = false,
  conversationId,
  messageId,
  onFollowUp,
  onOpenCanvas,
  onArtifactChange,
}: KnowledgeArtifactBlockProps) {
  const [overrideSource, setOverrideSource] = useState<string | null>(null);
  const [overrideArtifact, setOverrideArtifact] = useState<KnowledgeArtifactSpec | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setOverrideSource(null);
    setOverrideArtifact(null);
    setSaved(false);
  }, [code, language]);

  const activeSource = overrideSource ?? code;
  const isStreamingUnedited = streaming && overrideSource === null && overrideArtifact === null;
  const parsed = useMemo(
    () => (isStreamingUnedited ? null : parseKnowledgeFence(language, activeSource, title)),
    [isStreamingUnedited, language, activeSource, title],
  );

  const activeArtifact: KnowledgeArtifactSpec | null =
    overrideArtifact ?? (parsed?.ok ? parsed.artifact : null);

  const handleEditSource = useCallback((nextSource: string) => {
    const result = parseKnowledgeFence(language, nextSource, title);
    onArtifactChange?.(result.ok ? result.artifact : null);
    setSaved(false);
    setOverrideSource(nextSource);
    setOverrideArtifact(null);
  }, [language, title, onArtifactChange]);

  const handleUpdateArtifact = useCallback((next: KnowledgeArtifactSpec) => {
    setSaved(false);
    onArtifactChange?.(next);
    setOverrideArtifact(next);
    if (next.kind !== 'mermaid' && next.kind !== 'visual') {
      setOverrideSource(JSON.stringify(next, null, 2));
    }
  }, [onArtifactChange]);

  const handleSaveWorkspace = useCallback(async () => {
    if (!activeArtifact) return;
    if (nativeAvailable && api.saveKnowledgeArtifact) {
      await api.saveKnowledgeArtifact({
        conversationId: conversationId ?? null,
        messageId: messageId ?? null,
        groupKey: `${activeArtifact.kind}:${activeArtifact.id}`,
        kind: activeArtifact.kind,
        title: activeArtifact.title,
        specJson: JSON.stringify(activeArtifact),
        sourceText: activeSource,
        metadata: { language },
        saved: true,
      });
    } else {
      try {
        const key = 'locallm:kw:saved-artifacts';
        const existing = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[];
        const nextEntry = {
          id: `${activeArtifact.kind}:${activeArtifact.id}:${Date.now()}`,
          groupKey: `${activeArtifact.kind}:${activeArtifact.id}`,
          kind: activeArtifact.kind,
          title: activeArtifact.title,
          specJson: JSON.stringify(activeArtifact),
          sourceText: activeSource,
          saved: true,
          updatedAt: Date.now(),
        };
        localStorage.setItem(key, JSON.stringify([nextEntry, ...existing].slice(0, 50)));
      } catch {
        throw new Error('Could not save this item. Check available storage.');
      }
    }
    setSaved(true);
  }, [activeArtifact, activeSource, conversationId, language, messageId]);

  const handleExplain = useCallback(() => {
    if (!activeArtifact || !onFollowUp) return;
    onFollowUp(
      `Explain the "${activeArtifact.title}" (${activeArtifact.kind}) artifact above step by step, highlighting the most important takeaways.`,
    );
  }, [activeArtifact, onFollowUp]);

  const handleModify = useCallback(
    (instruction: string) => {
      if (!activeArtifact || !onFollowUp) return;
      onFollowUp(
        `Update the existing ${language} artifact (id: "${activeArtifact.id}", title: "${activeArtifact.title}") with the following change: ${instruction}\n\nKeep the same id and title so it updates as the next revision. Current source:\n\`\`\`${language}\n${activeSource.slice(0, 6000)}\n\`\`\``,
      );
    },
    [activeArtifact, activeSource, language, onFollowUp],
  );

  const handleRegenerate = useCallback(() => {
    if (!activeArtifact || !onFollowUp) return;
    onFollowUp(
      `Regenerate an improved, clearer version of the "${activeArtifact.title}" (${language}) artifact, preserving id "${activeArtifact.id}".`,
    );
  }, [activeArtifact, language, onFollowUp]);

  const handleRepairRequest = useCallback(
    (errText: string) => {
      if (!onFollowUp) return;
      onFollowUp(
        `Fix the error in the inline ${language} artifact (${errText}) and emit only the corrected \`\`\`${language}\`\`\` block:\n\`\`\`${language}\n${activeSource.slice(0, 4000)}\n\`\`\``,
      );
    },
    [activeSource, language, onFollowUp],
  );

  const kind: KnowledgeArtifactKind = knowledgeKindForLanguage(language) ?? 'mermaid';
  const kindLabel = KIND_LABELS[kind];

  // While streaming, hold a calm, fixed-structure placeholder until the fence finishes
  // so partial JSON/Mermaid never jitters or mounts heavy visualization runtimes prematurely.
  if (isStreamingUnedited) {
    const streamTitle = title || extractStreamingTitle(code) || 'Generating artifact';
    return (
      <div className="kw-card kw-card-streaming" role="status" aria-live="polite">
        <div className="kw-card-header">
          <div className="kw-card-title-group">
            <span className="kw-kind-tag">{kindLabel}</span>
            <strong className="kw-card-title">{streamTitle}</strong>
          </div>
          <span className="kw-streaming-badge">Live</span>
        </div>
        <div className="kw-loading-box kw-loading-streaming">{STREAM_LABELS[kind] ?? 'Building artifact…'}</div>
      </div>
    );
  }

  // Malformed finished artifact: safe Markdown/source fallback, never crashes chat.
  if (!activeArtifact) {
    const errMsg = parsed && !parsed.ok ? parsed.error : 'Artifact validation failed.';
    return (
      <div className="kw-card kw-card-error" role="region" aria-label="Fallback artifact source">
        <div className="kw-card-header">
          <div className="kw-card-title-group">
            <span className="kw-kind-tag">{kindLabel}</span>
            <strong className="kw-card-title">{title || 'Source fallback'}</strong>
          </div>
          {onFollowUp && (
            <button
              type="button"
              className="kw-action-btn"
              onClick={() => handleRepairRequest(errMsg)}
            >
              Repair with AI
            </button>
          )}
        </div>
        <div className="kw-engine-error">
          <p className="kw-engine-error-title">
            Could not validate this {kindLabel.toLowerCase()} block; showing raw source instead.
          </p>
          <p className="kw-engine-error-detail">{errMsg}</p>
          <pre className="kw-raw-pre">
            <code>{activeSource}</code>
          </pre>
        </div>
      </div>
    );
  }

  const renderEngine = (isExpanded: boolean) => {
    switch (activeArtifact.kind) {
      case 'visual':
        return <InteractiveVisual key={activeArtifact.source} artifact={activeArtifact} conversationId={conversationId}
          onRepair={onFollowUp ? handleRepairRequest : undefined} />;
      case 'mermaid':
        return (
          <MermaidDiagram
            artifact={activeArtifact}
            expanded={isExpanded}
            onRequestRepair={onFollowUp ? handleRepairRequest : undefined}
          />
        );
      case 'chart':
        return <EChartArtifact artifact={activeArtifact} expanded={isExpanded} />;
      case 'flow':
        return (
          <FlowGraphArtifact
            artifact={activeArtifact}
            expanded={isExpanded}
            onUpdateArtifact={handleUpdateArtifact}
          />
        );
      case 'sketch':
        return (
          <ExcalidrawArtifact
            artifact={activeArtifact}
            expanded={isExpanded}
            onUpdateArtifact={handleUpdateArtifact}
          />
        );
      case 'flashcards':
        return (
          <FlashcardDeck
            artifact={activeArtifact}
            conversationId={conversationId}
            messageId={messageId}
          />
        );
      case 'quiz':
        return (
          <QuizEngine
            artifact={activeArtifact}
            conversationId={conversationId}
            messageId={messageId}
          />
        );
      case 'simulation':
        return <SimulationEngine artifact={activeArtifact} />;
      case 'template':
        return (
          <TemplateArtifactView
            artifact={activeArtifact}
            onUpdateArtifact={handleUpdateArtifact}
          />
        );
    }
  };

  return (
    <ArtifactCard
      artifact={activeArtifact}
      rawSource={activeSource}
      repaired={parsed?.ok ? parsed.repaired : false}
      expanded={expanded}
      saved={saved}
      onEditSource={streaming ? undefined : handleEditSource}
      onSaveWorkspace={streaming ? undefined : handleSaveWorkspace}
      onOpenCanvas={streaming ? undefined : onOpenCanvas}
      onExplain={!streaming && onFollowUp ? handleExplain : undefined}
      onModify={!streaming && onFollowUp ? handleModify : undefined}
      onRegenerate={!streaming && onFollowUp ? handleRegenerate : undefined}
    >
      {(isExpanded) => (
        <Suspense
          fallback={
            <div className="kw-loading-box" role="status">
              Loading {activeArtifact.kind} view…
            </div>
          }
        >
          {renderEngine(isExpanded)}
        </Suspense>
      )}
    </ArtifactCard>
  );
}

export default KnowledgeArtifactBlock;
