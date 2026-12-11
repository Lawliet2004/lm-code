// Reusable Smart Templates Library covering Research, Education, Business & HR
// (including all required HR templates), Productivity, and Documentation.
// Each template can be edited locally or populated directly by the AI in chat.

import type { KnowledgeDomainProfile } from '../../lib/types';
import type { TemplateArtifact } from '../artifacts/schema';

export type TemplateCategory =
  | 'Research'
  | 'Education'
  | 'HR'
  | 'Business'
  | 'Productivity'
  | 'Documentation';

export interface SmartTemplateDefinition {
  id: string;
  title: string;
  category: TemplateCategory;
  domainProfile: KnowledgeDomainProfile;
  description: string;
  aiPromptStarter: string;
  artifact: TemplateArtifact;
}

function tpl(
  id: string,
  title: string,
  category: TemplateCategory,
  domainProfile: KnowledgeDomainProfile,
  description: string,
  aiPromptStarter: string,
  artifact: Omit<TemplateArtifact, 'schemaVersion' | 'kind' | 'id' | 'title' | 'category'>,
): SmartTemplateDefinition {
  return {
    id,
    title,
    category,
    domainProfile,
    description,
    aiPromptStarter,
    artifact: {
      schemaVersion: 1,
      kind: 'template',
      id,
      title,
      category,
      ...artifact,
    },
  };
}

export const SMART_TEMPLATES: SmartTemplateDefinition[] = [
  // ── HR (Dedicated Human Resources Templates) ──────────────────────────────
  tpl(
    'hr-job-description',
    'Job Description',
    'HR',
    'hr',
    'Structured, inclusive role description with outcomes, must-have skills, and compensation band.',
    '/template Create a complete Job Description using locallm-template for the role: ',
    {
      templateKind: 'document',
      summary: 'Define role impact, responsibilities, qualifications, and team context clearly.',
      sections: [
        {
          id: 'role-meta',
          heading: 'Role Overview',
          fields: [
            { label: 'Job Title', value: '' },
            { label: 'Department & Reporting Line', value: '' },
            { label: 'Location / Work Model', value: 'Hybrid / Remote / On-site' },
            { label: 'Compensation Range', value: '' },
          ],
        },
        {
          id: 'responsibilities',
          heading: 'Core Responsibilities & 6-Month Outcomes',
          fields: [
            { label: 'Mission', value: '' },
            { label: 'Key Responsibilities', value: '' },
            { label: 'Success in First 6 Months', value: '' },
          ],
        },
        {
          id: 'qualifications',
          heading: 'Qualifications',
          fields: [
            { label: 'Required Experience', value: '' },
            { label: 'Preferred / Nice-to-Have', value: '' },
          ],
        },
      ],
      items: [],
    },
  ),
  tpl(
    'hr-interview-question-bank',
    'Interview Question Bank',
    'HR',
    'hr',
    'Competency-based interview questions with strong vs weak signal rubrics.',
    '/template Generate a structured Interview Question Bank with strong/weak signals for: ',
    {
      templateKind: 'matrix',
      summary: 'Standardize interview loops with consistent behavioral, technical, and collaboration prompts.',
      sections: [
        {
          id: 'loop-context',
          heading: 'Role & Stage',
          fields: [
            { label: 'Target Role', value: '' },
            { label: 'Interview Stage', value: 'Hiring Manager / Technical / Culture & Collaboration' },
          ],
        },
      ],
      columns: ['Competency', 'Question', 'Strong Signal', 'Red Flag'],
      rows: [
        ['Problem Solving', 'Walk through an ambiguous problem you broke down end-to-end.', 'Clarifies constraints, weighs trade-offs, validates outcomes.', 'Jumps to one solution without checking requirements.'],
        ['Collaboration', 'Tell me about a time you disagreed with a peer or stakeholder.', 'Listens carefully, uses data, aligns on shared goal.', 'Blames others or escalates without discussion.'],
        ['Ownership', 'Describe a mistake in production or a missed deadline.', 'Owns impact, fixes root cause, builds preventative guardrails.', 'Deflects responsibility.'],
      ],
      items: [],
    },
  ),
  tpl(
    'hr-candidate-scorecard',
    'Candidate Assessment Scorecard',
    'HR',
    'hr',
    'Structured weighted candidate scorecard with evidence notes and hire recommendation.',
    '/template Populate a Candidate Assessment Scorecard for: ',
    {
      templateKind: 'scorecard',
      summary: 'Rate each core competency from 1–5 with concrete interview evidence before debrief.',
      sections: [
        {
          id: 'cand-info',
          heading: 'Candidate & Loop Metadata',
          fields: [
            { label: 'Candidate Name', value: '' },
            { label: 'Role & Level', value: '' },
            { label: 'Interviewer', value: '' },
            { label: 'Overall Recommendation', value: 'Strong Hire / Hire / Mixed / No Hire' },
          ],
        },
      ],
      items: [
        { id: 'c1', text: 'Core Domain & Technical Execution', status: 'todo', score: 0, maxScore: 5, notes: 'Cite concrete examples' },
        { id: 'c2', text: 'System & Structured Thinking', status: 'todo', score: 0, maxScore: 5, notes: 'Trade-offs and clarity' },
        { id: 'c3', text: 'Communication & Stakeholder Alignment', status: 'todo', score: 0, maxScore: 5, notes: '' },
        { id: 'c4', text: 'Ownership & Learning Agility', status: 'todo', score: 0, maxScore: 5, notes: '' },
        { id: 'c5', text: 'Team Values & Collaboration', status: 'todo', score: 0, maxScore: 5, notes: '' },
      ],
    },
  ),
  tpl(
    'hr-onboarding-plan',
    '30-60-90 Day Onboarding Plan',
    'HR',
    'hr',
    'Structured new-hire onboarding checklist covering Day 1 setup, Day 30 learning, Day 60 delivery, and Day 90 ownership.',
    '/template Create a 30-60-90 Day Onboarding Plan for a new hire in the role: ',
    {
      templateKind: 'roadmap',
      summary: 'Set clear milestones, buddies, and check-ins for a smooth ramp-up.',
      sections: [
        {
          id: 'onb-meta',
          heading: 'New Hire Details',
          fields: [
            { label: 'New Hire & Role', value: '' },
            { label: 'Manager & Onboarding Buddy', value: '' },
            { label: 'Start Date', value: '' },
          ],
        },
      ],
      items: [
        { id: 'o1', text: 'Day 1–7: Accounts, workspace access, team introductions, product walkthrough', status: 'todo', tag: 'Week 1' },
        { id: 'o2', text: 'Day 30: Complete core training, shadow key workflows, ship first scoped deliverable', status: 'todo', tag: 'Day 30' },
        { id: 'o3', text: 'Day 60: Independently own recurring project deliverables and gather peer feedback', status: 'todo', tag: 'Day 60' },
        { id: 'o4', text: 'Day 90: Lead a cross-functional initiative and complete 90-day alignment review', status: 'todo', tag: 'Day 90' },
      ],
    },
  ),
  tpl(
    'hr-training-matrix',
    'Training & Skills Matrix',
    'HR',
    'hr',
    'Team competency matrix tracking required certifications, skill levels, and upskilling priorities.',
    '/template Build a Training & Skills Matrix for this team or department: ',
    {
      templateKind: 'matrix',
      summary: 'Map current proficiency against target levels to prioritize L&D budget.',
      sections: [
        {
          id: 'tm-scope',
          heading: 'Team Scope',
          fields: [
            { label: 'Team / Function', value: '' },
            { label: 'Review Quarter', value: '' },
          ],
        },
      ],
      columns: ['Skill / Compliance Area', 'Target Level', 'Current Coverage', 'Training Action', 'Owner'],
      rows: [
        ['Security & Data Privacy', 'Mandatory (100%)', '85%', 'Quarterly refresher module', 'HR Ops'],
        ['Interviewing & Bias Mitigation', 'All Hiring Managers', '60%', '2-hour workshop', 'People Partner'],
        ['AI & Analytics Literacy', 'Intermediate', '45%', 'Hands-on internal lab', 'L&D Lead'],
      ],
      items: [],
    },
  ),
  tpl(
    'hr-performance-review',
    'Performance Review Template',
    'HR',
    'hr',
    'Balanced performance review covering impact, strengths, growth areas, ratings, and next-cycle goals.',
    '/template Draft a structured Performance Review Template for: ',
    {
      templateKind: 'scorecard',
      summary: 'Evaluate outcomes, behaviors, and career growth transparently.',
      sections: [
        {
          id: 'pr-meta',
          heading: 'Review Summary',
          fields: [
            { label: 'Employee & Role', value: '' },
            { label: 'Review Period', value: '' },
            { label: 'Key Achievements & Measurable Impact', value: '' },
            { label: 'Growth Priorities & Next-Cycle Goals', value: '' },
          ],
        },
      ],
      items: [
        { id: 'p1', text: 'Goal Execution & Quality of Delivery', status: 'todo', score: 0, maxScore: 5 },
        { id: 'p2', text: 'Cross-Team Collaboration & Mentorship', status: 'todo', score: 0, maxScore: 5 },
        { id: 'p3', text: 'Initiative & Continuous Improvement', status: 'todo', score: 0, maxScore: 5 },
        { id: 'p4', text: 'Role Mastery & Strategic Impact', status: 'todo', score: 0, maxScore: 5 },
      ],
    },
  ),

  // ── Research ──────────────────────────────────────────────────────────────
  tpl('research-notes', 'Research Notes', 'Research', 'research_learning', 'Structured synthesis of sources, findings, open questions, and next leads.', '/template Create structured Research Notes on: ', {
    templateKind: 'document',
    sections: [
      { id: 'r1', heading: 'Research Question & Scope', fields: [{ label: 'Core Question', value: '' }, { label: 'Key Sources', value: '' }] },
      { id: 'r2', heading: 'Findings & Insights', fields: [{ label: 'Primary Takeaways', value: '' }, { label: 'Contradictions / Gaps', value: '' }] },
    ],
    items: [{ id: 'ri1', text: 'Verify primary citations', status: 'todo' }],
  }),
  tpl('research-lit-review', 'Literature Review', 'Research', 'research_learning', 'Compare papers across methodology, datasets, key claims, and limitations.', '/template Build a Literature Review matrix for: ', {
    templateKind: 'matrix',
    sections: [{ id: 'lr1', heading: 'Theme & Scope', fields: [{ label: 'Topic', value: '' }, { label: 'Timeframe', value: '' }] }],
    columns: ['Paper / Author', 'Methodology', 'Key Findings', 'Limitations'],
    rows: [['Study A (2024)', 'Empirical benchmark', 'Summarize main result', 'Small sample size']],
    items: [],
  }),
  tpl('research-paper-analysis', 'Paper Analysis', 'Research', 'research_learning', 'Deep single-paper breakdown: thesis, method, evidence, reproducibility, critique.', '/template Fill out a Paper Analysis template for: ', {
    templateKind: 'document',
    sections: [
      { id: 'pa1', heading: 'Citation & Thesis', fields: [{ label: 'Title & Authors', value: '' }, { label: 'Core Contribution', value: '' }] },
      { id: 'pa2', heading: 'Method & Critique', fields: [{ label: 'Methodology', value: '' }, { label: 'Strengths', value: '' }, { label: 'Weaknesses & Open Questions', value: '' }] },
    ],
    items: [],
  }),
  tpl('research-proposal', 'Research Proposal', 'Research', 'research_learning', 'Problem statement, literature gap, hypothesis, method, timeline, and expected outcomes.', '/template Draft a Research Proposal for: ', {
    templateKind: 'document',
    sections: [
      { id: 'rp1', heading: 'Problem & Motivation', fields: [{ label: 'Title', value: '' }, { label: 'Problem Statement', value: '' }, { label: 'Hypothesis', value: '' }] },
      { id: 'rp2', heading: 'Methodology & Milestones', fields: [{ label: 'Study Design', value: '' }, { label: 'Success Metrics', value: '' }] },
    ],
    items: [],
  }),
  tpl('research-hypothesis', 'Hypothesis Evaluation', 'Research', 'research_learning', 'Score supporting vs refuting evidence and identify falsification tests.', '/template Create a Hypothesis Evaluation template for: ', {
    templateKind: 'matrix',
    sections: [{ id: 'he1', heading: 'Hypothesis Statement', fields: [{ label: 'Null Hypothesis (H0)', value: '' }, { label: 'Alternative Hypothesis (H1)', value: '' }] }],
    columns: ['Evidence / Observation', 'Direction', 'Confidence', 'Notes'],
    rows: [['Observation 1', 'Supports / Refutes', 'Medium', 'Check confounding variables']],
    items: [],
  }),
  tpl('research-experimental-design', 'Experimental Design', 'Research', 'research_learning', 'Variables, control group, sample sizing, threats to validity, and measurement plan.', '/template Design an experiment using locallm-template for: ', {
    templateKind: 'document',
    sections: [
      { id: 'ed1', heading: 'Variables & Controls', fields: [{ label: 'Independent Variable', value: '' }, { label: 'Dependent Metrics', value: '' }, { label: 'Control Condition', value: '' }] },
      { id: 'ed2', heading: 'Protocol & Validity', fields: [{ label: 'Sampling & Randomization', value: '' }, { label: 'Threats to Validity', value: '' }] },
    ],
    items: [{ id: 'ed-c1', text: 'Pre-register evaluation criteria', status: 'todo' }],
  }),
  tpl('research-evidence-comparison', 'Evidence Comparison', 'Research', 'research_learning', 'Side-by-side comparison of competing claims, sources, and methodological rigor.', '/template Compare evidence side-by-side for: ', {
    templateKind: 'matrix',
    sections: [{ id: 'ec1', heading: 'Decision / Claim Under Review', fields: [{ label: 'Question', value: '' }] }],
    columns: ['Claim', 'Source Quality', 'Supporting Evidence', 'Counter-Evidence'],
    rows: [['Claim 1', 'Peer-reviewed / Primary', 'Key data point', 'Known caveat']],
    items: [],
  }),

  // ── Education ─────────────────────────────────────────────────────────────
  tpl('edu-cornell-notes', 'Cornell Notes', 'Education', 'research_learning', 'Classic cues, detailed notes, and bottom synthesis summary for active recall.', '/template Create Cornell Notes for studying: ', {
    templateKind: 'cornell',
    sections: [
      { id: 'cn-cues', heading: 'Cues & Questions', fields: [{ label: 'Key Terms & Questions', value: '' }] },
      { id: 'cn-notes', heading: 'Detailed Notes', fields: [{ label: 'Concepts, Diagrams & Examples', value: '' }] },
      { id: 'cn-summary', heading: 'Summary (In Your Own Words)', fields: [{ label: 'Bottom-Line Synthesis', value: '' }] },
    ],
    items: [],
  }),
  tpl('edu-study-guide', 'Study Guide', 'Education', 'research_learning', 'Learning objectives, core concepts, key formulas, common traps, and self-test checklist.', '/template Build a comprehensive Study Guide for: ', {
    templateKind: 'document',
    sections: [
      { id: 'sg1', heading: 'Core Concepts', fields: [{ label: 'Topic & Scope', value: '' }, { label: 'Key Mental Models', value: '' }, { label: 'Common Misconceptions', value: '' }] },
    ],
    items: [
      { id: 'sg-i1', text: 'Review core definitions and examples', status: 'todo' },
      { id: 'sg-i2', text: 'Complete practice quiz without notes', status: 'todo' },
    ],
  }),
  tpl('edu-revision-sheet', 'Revision Checklist & Formula Sheet', 'Education', 'research_learning', 'High-density exam revision checklist and key definitions/formulas.', '/template Create a Revision Sheet for: ', {
    templateKind: 'checklist',
    sections: [{ id: 'rs1', heading: 'Must-Know Formulas & Rules', fields: [{ label: 'Key Formulas / Theorems', value: '' }] }],
    items: [
      { id: 'rs-i1', text: 'Master fundamentals', status: 'todo', tag: 'Core' },
      { id: 'rs-i2', text: 'Solve timed practice problems', status: 'todo', tag: 'Practice' },
    ],
  }),
  tpl('edu-chapter-summary', 'Chapter Summary', 'Education', 'research_learning', 'Chapter thesis, section takeaways, vocabulary glossary, and review questions.', '/template Create a Chapter Summary template for: ', {
    templateKind: 'document',
    sections: [
      { id: 'cs1', heading: 'Chapter Overview', fields: [{ label: 'Chapter & Source', value: '' }, { label: 'Main Argument', value: '' }, { label: 'Glossary Terms', value: '' }] },
    ],
    items: [],
  }),
  tpl('edu-lecture-notes', 'Lecture Notes', 'Education', 'research_learning', 'Structured lecture capture with timestamps, examples, and follow-up questions.', '/template Organize Lecture Notes on: ', {
    templateKind: 'document',
    sections: [
      { id: 'ln1', heading: 'Session Info', fields: [{ label: 'Course / Speaker', value: '' }, { label: 'Main Ideas', value: '' }, { label: 'Questions to Clarify', value: '' }] },
    ],
    items: [],
  }),
  tpl('edu-flashcard-starter', 'Flashcard Deck Starter', 'Education', 'research_learning', 'Generate an interactive 8-card study deck directly inside chat.', '/flashcards Create an 8-card interactive flashcard deck covering: ', {
    templateKind: 'checklist',
    summary: 'Tip: click "Fill with AI" to generate an interactive flippable flashcard deck for your topic.',
    sections: [{ id: 'fc1', heading: 'Deck Plan', fields: [{ label: 'Subject', value: '' }, { label: 'Difficulty', value: 'Intermediate' }] }],
    items: [],
  }),
  tpl('edu-practice-exam', 'Practice Examination', 'Education', 'research_learning', 'Generate a multi-format practice exam (MCQ, True/False, Fill-in-blank, Matching).', '/quiz Create a 6-question mixed-format practice exam with explanations on: ', {
    templateKind: 'checklist',
    summary: 'Tip: click "Fill with AI" to launch an interactive scored quiz in chat.',
    sections: [{ id: 'pe1', heading: 'Exam Blueprint', fields: [{ label: 'Topic', value: '' }, { label: 'Target Level', value: 'Intermediate' }] }],
    items: [],
  }),

  // ── Business ──────────────────────────────────────────────────────────────
  tpl('biz-swot', 'SWOT Analysis', 'Business', 'business_management', '2×2 strategic grid for Strengths, Weaknesses, Opportunities, and Threats.', '/template Create a detailed SWOT Analysis for: ', {
    templateKind: 'swot',
    sections: [
      { id: 'sw-s', heading: 'Strengths (Internal)', fields: [{ label: 'Core Advantages', value: '' }] },
      { id: 'sw-w', heading: 'Weaknesses (Internal)', fields: [{ label: 'Gaps & Constraints', value: '' }] },
      { id: 'sw-o', heading: 'Opportunities (External)', fields: [{ label: 'Market Tailwinds', value: '' }] },
      { id: 'sw-t', heading: 'Threats (External)', fields: [{ label: 'Risks & Competition', value: '' }] },
    ],
    items: [],
  }),
  tpl('biz-plan', 'One-Page Business Plan', 'Business', 'business_management', 'Value proposition, target customers, unit economics, GTM strategy, and milestones.', '/template Populate a One-Page Business Plan for: ', {
    templateKind: 'document',
    sections: [
      { id: 'bp1', heading: 'Strategy & Market', fields: [{ label: 'Problem & Value Proposition', value: '' }, { label: 'Target Customer Segment', value: '' }, { label: 'Revenue Model & Pricing', value: '' }] },
      { id: 'bp2', heading: 'Execution', fields: [{ label: 'Go-To-Market Channels', value: '' }, { label: 'Key Metrics (KPIs)', value: '' }] },
    ],
    items: [],
  }),
  tpl('biz-meeting-notes', 'Meeting Notes & Action Items', 'Business', 'business_management', 'Agenda, decisions made, open risks, and owned action checklist.', '/template Structure Meeting Notes and action items from: ', {
    templateKind: 'checklist',
    sections: [
      { id: 'mn1', heading: 'Meeting Context', fields: [{ label: 'Meeting Title & Date', value: '' }, { label: 'Key Decisions Made', value: '' }] },
    ],
    items: [{ id: 'mn-i1', text: 'Follow up on key action item', status: 'todo', owner: 'Owner', due: 'This week' }],
  }),
  tpl('biz-project-proposal', 'Project Proposal', 'Business', 'business_management', 'Business case, scope, non-goals, resources, budget, and timeline.', '/template Write a structured Project Proposal for: ', {
    templateKind: 'document',
    sections: [
      { id: 'pp1', heading: 'Executive Pitch', fields: [{ label: 'Goal & Business Impact', value: '' }, { label: 'In Scope / Out of Scope', value: '' }] },
      { id: 'pp2', heading: 'Plan & Risks', fields: [{ label: 'Milestones & Resources', value: '' }, { label: 'Top Risks & Mitigations', value: '' }] },
    ],
    items: [],
  }),

  // ── Productivity ──────────────────────────────────────────────────────────
  tpl('prod-daily-planner', 'Daily Planner', 'Productivity', 'productivity_planning', 'Top 3 priorities, focused time blocks, and end-of-day reflection.', '/template Build a focused Daily Planner for today with these tasks: ', {
    templateKind: 'checklist',
    sections: [
      { id: 'dp1', heading: 'Focus & Energy', fields: [{ label: 'Top 3 Must-Win Outcomes', value: '' }, { label: 'Deep Work Blocks', value: '' }] },
    ],
    items: [
      { id: 'dp-i1', text: 'Priority 1', status: 'todo', tag: 'Morning' },
      { id: 'dp-i2', text: 'Priority 2', status: 'todo', tag: 'Afternoon' },
    ],
  }),
  tpl('prod-weekly-planner', 'Weekly Planner', 'Productivity', 'productivity_planning', 'Weekly objectives, key milestones, habits, and review.', '/template Create a Weekly Planner for: ', {
    templateKind: 'roadmap',
    sections: [{ id: 'wp1', heading: 'Weekly Theme', fields: [{ label: 'Primary Objectives', value: '' }] }],
    items: [
      { id: 'wp-1', text: 'Monday–Tuesday: Deep work milestone', status: 'todo', tag: 'Early week' },
      { id: 'wp-2', text: 'Wednesday–Thursday: Reviews & iteration', status: 'todo', tag: 'Mid week' },
      { id: 'wp-3', text: 'Friday: Ship, document, and reflect', status: 'todo', tag: 'Wrap-up' },
    ],
  }),
  tpl('prod-task-checklist', 'Actionable Task Checklist', 'Productivity', 'productivity_planning', 'Clean interactive checklist with owners, due dates, and completion counter.', '/template Generate a prioritized Task Checklist for: ', {
    templateKind: 'checklist',
    sections: [],
    items: [
      { id: 'tc1', text: 'Define acceptance criteria', status: 'todo' },
      { id: 'tc2', text: 'Execute core deliverable', status: 'todo' },
      { id: 'tc3', text: 'Review and finalize', status: 'todo' },
    ],
  }),
  tpl('prod-kanban', 'Kanban Board', 'Productivity', 'productivity_planning', 'Interactive To Do / In Progress / Done board right inside chat.', '/template Create a Kanban Board using locallm-template for: ', {
    templateKind: 'kanban',
    sections: [],
    items: [
      { id: 'kb1', text: 'Research requirements', status: 'done' },
      { id: 'kb2', text: 'Draft first milestone', status: 'doing' },
      { id: 'kb3', text: 'Review & publish', status: 'todo' },
    ],
  }),
  tpl('prod-roadmap', 'Project Roadmap', 'Productivity', 'productivity_planning', 'Phased milestones, deliverables, and owners with status tracking.', '/template Build a Project Roadmap for: ', {
    templateKind: 'roadmap',
    sections: [{ id: 'rm1', heading: 'Vision & Horizon', fields: [{ label: 'North Star Goal', value: '' }, { label: 'Time Horizon', value: 'Q1–Q4' }] }],
    items: [
      { id: 'rm-1', text: 'Phase 1: Discovery & Design', status: 'done', tag: 'Phase 1' },
      { id: 'rm-2', text: 'Phase 2: Core Build & Pilot', status: 'doing', tag: 'Phase 2' },
      { id: 'rm-3', text: 'Phase 3: Rollout & Optimization', status: 'todo', tag: 'Phase 3' },
    ],
  }),
  tpl('prod-decision-risk', 'Decision & Risk Matrix', 'Productivity', 'productivity_planning', 'Weighted option evaluation plus risk likelihood/impact mitigation table.', '/template Create a Decision & Risk Matrix comparing: ', {
    templateKind: 'matrix',
    sections: [{ id: 'dm1', heading: 'Decision Context', fields: [{ label: 'Decision to Make', value: '' }, { label: 'Key Constraints', value: '' }] }],
    columns: ['Option / Risk', 'Impact', 'Likelihood / Cost', 'Mitigation / Recommendation'],
    rows: [['Option A', 'High', 'Low', 'Strong baseline choice']],
    items: [],
  }),

  // ── Documentation ─────────────────────────────────────────────────────────
  tpl('doc-technical-report', 'Technical Report', 'Documentation', 'general', 'Abstract, architecture/method, findings, trade-offs, and recommendations.', '/template Draft a Technical Report on: ', {
    templateKind: 'document',
    sections: [
      { id: 'tr1', heading: 'Abstract & Context', fields: [{ label: 'Problem & Scope', value: '' }, { label: 'Architecture / Approach', value: '' }] },
      { id: 'tr2', heading: 'Analysis & Recommendations', fields: [{ label: 'Key Findings', value: '' }, { label: 'Trade-offs & Next Steps', value: '' }] },
    ],
    items: [],
  }),
  tpl('doc-comparison-report', 'Comparison Report', 'Documentation', 'data_analysis', 'Multi-option comparison matrix with pros, cons, and a final recommendation.', '/template Build a Comparison Report comparing: ', {
    templateKind: 'matrix',
    sections: [{ id: 'cr1', heading: 'Verdict', fields: [{ label: 'Recommended Option & Why', value: '' }] }],
    columns: ['Criterion', 'Option A', 'Option B', 'Option C'],
    rows: [
      ['Strengths', '', '', ''],
      ['Trade-offs', '', '', ''],
      ['Best Fit', '', '', ''],
    ],
    items: [],
  }),
  tpl('doc-executive-summary', 'Executive Summary', 'Documentation', 'business_management', 'One-page leadership brief: headline decision, evidence, risks, and ask.', '/template Write an Executive Summary for: ', {
    templateKind: 'document',
    sections: [
      { id: 'es1', heading: 'Bottom Line Up Front', fields: [{ label: 'Headline Recommendation', value: '' }, { label: 'Key Evidence', value: '' }, { label: 'Decision / Resources Needed', value: '' }] },
    ],
    items: [],
  }),
  tpl('doc-presentation-outline', 'Presentation Outline', 'Documentation', 'general', 'Slide-by-slide narrative arc with key visuals and speaker notes.', '/template Create a Presentation Outline for: ', {
    templateKind: 'matrix',
    sections: [{ id: 'po1', heading: 'Audience & Goal', fields: [{ label: 'Audience', value: '' }, { label: 'Core Takeaway', value: '' }] }],
    columns: ['Slide', 'Headline', 'Visual / Chart Idea', 'Key Talking Point'],
    rows: [
      ['1', 'Title & Hook', 'Clean cover', 'Why this matters now'],
      ['2', 'The Problem', 'Flowchart or metric', 'Current bottleneck'],
      ['3', 'Proposed Solution', 'Architecture diagram', 'How it solves the problem'],
      ['4', 'Next Steps', 'Timeline / roadmap', 'Concrete owners and dates'],
    ],
    items: [],
  }),
];

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  'HR',
  'Research',
  'Education',
  'Business',
  'Productivity',
  'Documentation',
];
