// Reusable Settings toggle between Software Engineering and Knowledge Work.
// Lives in Settings -> General and Settings -> Knowledge Work (never in composer).

import { BookOpen, Check, Code2 } from 'lucide-react';
import { useWorkMode } from '../hooks/useWorkMode';
import type { KnowledgeDomainProfile } from '../../lib/types';
import '../knowledge.css';

export const DOMAIN_PROFILES: {
  id: KnowledgeDomainProfile;
  label: string;
  description: string;
}[] = [
  {
    id: 'general',
    label: 'General Knowledge',
    description: 'Balanced prose, diagrams, charts, and study tools on demand.',
  },
  {
    id: 'research_learning',
    label: 'Research & Learning',
    description: 'Concept maps, literature matrices, simulations, flashcards, and quizzes.',
  },
  {
    id: 'hr',
    label: 'Human Resources (HR)',
    description: 'Job descriptions, interview question banks, candidate scorecards, onboarding, and reviews.',
  },
  {
    id: 'business_management',
    label: 'Business & Management',
    description: 'SWOT matrices, proposals, KPI comparison charts, and executive briefs.',
  },
  {
    id: 'data_analysis',
    label: 'Data Analysis',
    description: 'ECharts visualizations, summary tables, statistical plots, and CSV exports.',
  },
  {
    id: 'productivity_planning',
    label: 'Productivity & Planning',
    description: 'Roadmaps, Gantt timelines, Kanban boards, checklists, and risk matrices.',
  },
];

export function WorkModeToggle({
  conversationId = null,
  disabled = false,
  detailed = false,
}: {
  conversationId?: string | null;
  disabled?: boolean;
  detailed?: boolean;
}) {
  const { settings, saving, error, setMode } = useWorkMode(conversationId);
  const active = settings.effectiveMode;

  if (detailed) {
    return (
      <section className="preference-section" aria-labelledby="work-mode-label">
        <div className="preference-section-heading">
          <h2 id="work-mode-label">Work mode</h2>
        </div>
        <div className="settings-mode-options" role="group" aria-labelledby="work-mode-label">
          {(
            [
              [
                'software_engineering',
                Code2,
                'Software Engineering',
                'Write code, edit files and run tools.',
              ],
              ['knowledge_work', BookOpen, 'Knowledge Work', 'Study, research and explore diagrams.'],
            ] as const
          ).map(([mode, Icon, label, description]) => (
            <button
              key={mode}
              type="button"
              aria-label={label}
              aria-pressed={active === mode}
              disabled={disabled || saving}
              onClick={() => void setMode(mode)}
            >
              <Icon size={20} aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                <small>{description}</small>
              </span>
              <span className="settings-mode-mark" aria-hidden="true">
                {active === mode && <Check size={12} strokeWidth={3} />}
              </span>
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <div className="preference-row">
      <div className="preference-copy">
        <span className="preference-title" id="work-mode-label">
          Work mode
        </span>
        <span className="preference-desc">
          Choose Knowledge Work for study, research and interactive answers.
        </span>
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </div>
      <div className="kw-mode-segmented" role="group" aria-labelledby="work-mode-label">
        <button
          type="button"
          className="kw-mode-btn"
          disabled={disabled || saving}
          aria-pressed={active === 'software_engineering'}
          onClick={() => void setMode('software_engineering')}
        >
          <Code2 size={14} />
          <span>Software Engineering</span>
        </button>
        <button
          type="button"
          className="kw-mode-btn"
          disabled={disabled || saving}
          aria-pressed={active === 'knowledge_work'}
          onClick={() => void setMode('knowledge_work')}
        >
          <BookOpen size={14} />
          <span>Knowledge Work</span>
        </button>
      </div>
    </div>
  );
}
