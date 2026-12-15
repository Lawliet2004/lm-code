import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FlashcardDeck } from './FlashcardDeck';
import { QuizEngine, evaluateQuestion } from './QuizEngine';
import { SimulationEngine } from './SimulationEngine';
import { TemplateArtifactView } from './TemplateArtifact';
import { KnowledgeArtifactBlock } from '../components/KnowledgeArtifactBlock';
import { extractArtifacts } from '../../lib/canvas';
import { SMART_TEMPLATES } from '../templates/catalog';
import { parseKnowledgeFence } from '../artifacts/parser';
import { TemplateArtifactSchema } from '../artifacts/schema';
import type {
  FlashcardsArtifact,
  QuizArtifact,
  SimulationArtifact,
  TemplateArtifact,
} from '../artifacts/schema';

describe('Interactive Knowledge Work engines', () => {
  it('flips flashcards, tracks known/revision status, shuffles, and updates progress', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const deck: FlashcardsArtifact = {
      schemaVersion: 1,
      kind: 'flashcards',
      id: 'tcp-deck',
      title: 'TCP Basics',
      cards: [
        { id: 'c1', front: 'What is Slow Start?', back: 'Exponential cwnd growth per RTT.', tag: 'Congestion' },
        { id: 'c2', front: 'What is AIMD?', back: 'Additive Increase Multiplicative Decrease.' },
      ],
    };

    render(<FlashcardDeck artifact={deck} conversationId="conv-1" />);
    expect(screen.getByText('What is Slow Start?')).toBeInTheDocument();
    expect(screen.getByText('0 / 2 known (0%)')).toBeInTheDocument();

    // Flip card
    const cardBtn = screen.getByRole('button', { name: /Question side/i });
    await user.click(cardBtn);
    expect(cardBtn).toHaveAttribute('aria-pressed', 'true');

    // Mark known -> advances to card 2 and updates mastery to 50%
    await user.click(screen.getByRole('button', { name: /Mark known/i }));
    expect(screen.getByText('1 / 2 known (50%)')).toBeInTheDocument();
    expect(screen.getByText('What is AIMD?')).toBeInTheDocument();

    // Mark second card as needs revision
    await user.click(screen.getByRole('button', { name: /Needs revision/i }));
    expect(screen.getByText('1 needs revision')).toBeInTheDocument();
  });

  it('evaluates all five quiz types accurately, shows explanations, and supports retake', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const quiz: QuizArtifact = {
      schemaVersion: 1,
      kind: 'quiz',
      id: 'os-quiz',
      title: 'Operating Systems Check',
      difficulty: 'intermediate',
      questions: [
        { id: 'q1', type: 'mcq', prompt: 'What manages virtual memory?', options: ['Compiler', 'MMU'], answer: 1, explanation: 'The MMU translates virtual addresses.' },
        { id: 'q2', type: 'true_false', prompt: 'Threads share process heap memory.', answer: true, explanation: 'Threads share address space.' },
        { id: 'q3', type: 'fill_blank', prompt: 'A deadlock requires mutual exclusion and circular ____.', answer: 'wait', explanation: 'Circular wait is one of Coffman conditions.' },
        { id: 'q4', type: 'multi_select', prompt: 'Select preemptive schedulers', options: ['Round Robin', 'FCFS', 'SRTF'], answer: [0, 2], explanation: 'RR and SRTF are preemptive.' },
        { id: 'q5', type: 'matching', prompt: 'Match OS structures', pairs: [{ left: 'PCB', right: 'Process state' }, { left: 'TLB', right: 'Page cache' }], explanation: 'PCB stores process metadata; TLB caches page translations.' },
      ],
    };

    // Pure evaluator sanity checks
    expect(evaluateQuestion(quiz.questions[2], '  WAIT ')).toBe(true);
    expect(evaluateQuestion(quiz.questions[3], [2, 0])).toBe(true);
    expect(evaluateQuestion(quiz.questions[3], [0])).toBe(false);

    render(<QuizEngine artifact={quiz} conversationId="conv-quiz" />);

    await user.click(screen.getByLabelText('MMU'));
    await user.click(screen.getByRole('button', { name: 'True' }));
    await user.type(screen.getByLabelText('Answer for question 3'), 'wait');
    await user.click(screen.getByLabelText('Round Robin'));
    await user.click(screen.getByLabelText('SRTF'));
    await user.selectOptions(screen.getByLabelText('Match for PCB'), 'Process state');
    await user.selectOptions(screen.getByLabelText('Match for TLB'), 'Page cache');

    await user.click(screen.getByRole('button', { name: 'Check answers' }));
    expect(screen.getByText('Score: 5 / 5 (100%)')).toBeInTheDocument();
    expect(screen.getByText(/The MMU translates virtual addresses/i)).toBeInTheDocument();

    // Retake resets score
    await user.click(screen.getByRole('button', { name: 'Retake quiz' }));
    expect(screen.queryByText('Score: 5 / 5 (100%)')).not.toBeInTheDocument();
  });

  it('runs deterministic simulations including TCP congestion control and CPU scheduling', async () => {
    const user = userEvent.setup();
    const tcpSim: SimulationArtifact = {
      schemaVersion: 1,
      kind: 'simulation',
      id: 'tcp-sim',
      title: 'TCP AIMD Simulator',
      simKind: 'tcp-congestion',
      params: { initialSsthresh: 16, lossRtt: 8 },
    };
    const { rerender } = render(<SimulationEngine artifact={tcpSim} />);
    expect(screen.getByRole('img', { name: /TCP congestion window simulation/i })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/RTT 18:/i);

    await user.click(screen.getByLabelText('Reset simulation'));
    expect(screen.getByRole('status')).toHaveTextContent(/RTT 1:/i);

    const cpuSim: SimulationArtifact = {
      schemaVersion: 1,
      kind: 'simulation',
      id: 'cpu-sim',
      title: 'CPU Scheduler',
      simKind: 'cpu-scheduling',
      params: { algorithm: 'rr', quantum: 2 },
    };
    rerender(<SimulationEngine artifact={cpuSim} />);
    expect(screen.getByRole('img', { name: /CPU scheduling Gantt chart/i })).toBeInTheDocument();
    expect(screen.getByText(/Avg waiting time:/i)).toBeInTheDocument();
  });

  it('edits HR candidate scorecard scores live and adds checklist items', async () => {
    const user = userEvent.setup();
    const scorecard: TemplateArtifact = {
      schemaVersion: 1,
      kind: 'template',
      id: 'hr-sc',
      title: 'Candidate Assessment Scorecard',
      templateKind: 'scorecard',
      category: 'HR',
      sections: [{ id: 's1', heading: 'Candidate', fields: [{ label: 'Name', value: 'Alex' }] }],
      items: [
        { id: 'i1', text: 'System Design', status: 'todo', score: 4, maxScore: 5 },
        { id: 'i2', text: 'Communication', status: 'todo', score: 3, maxScore: 5 },
      ],
    };

    const onUpdate = vi.fn();
    render(<TemplateArtifactView artifact={scorecard} onUpdateArtifact={onUpdate} />);
    expect(screen.getByText('Score: 7 / 10 (70%)')).toBeInTheDocument();

    const addInput = screen.getByLabelText('Add template item');
    await user.type(addInput, 'Leadership{enter}');
    expect(screen.getByText('Leadership')).toBeInTheDocument();
    expect(onUpdate).toHaveBeenCalled();
  });

  it('renders streaming placeholder, safe fallback on broken JSON, and preserves artifact identity on Modify with AI', async () => {
    const user = userEvent.setup();
    const onFollowUp = vi.fn();

    const { rerender } = render(
      <KnowledgeArtifactBlock
        language="locallm-quiz"
        code='{"title":"Partial'
        streaming
        onFollowUp={onFollowUp}
      />,
    );
    expect(screen.getByText(/Preparing interactive quiz/i)).toBeInTheDocument();

    // Finished malformed JSON -> graceful fallback with Repair with AI
    rerender(
      <KnowledgeArtifactBlock
        language="locallm-quiz"
        code='{"title":"Broken'
        streaming={false}
        onFollowUp={onFollowUp}
      />,
    );
    expect(screen.getByText(/Could not validate this quiz block/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Repair with AI' }));
    expect(onFollowUp).toHaveBeenCalledWith(expect.stringContaining('Fix the syntax error'));

    // Valid artifact -> Modify with AI preserves id and title for revision tracking
    rerender(
      <KnowledgeArtifactBlock
        language="locallm-flashcards"
        code={JSON.stringify({
          id: 'os-deck',
          title: 'OS Concepts',
          cards: [{ id: 'c1', front: 'Kernel?', back: 'Core OS layer.' }],
        })}
        onFollowUp={onFollowUp}
      />,
    );
    await waitFor(() => expect(screen.getByText('OS Concepts')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Full-screen view' }));
    expect(screen.getByRole('dialog', { name: 'Full-screen: OS Concepts' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Full-screen: OS Concepts' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Modify with AI/i }));
    await user.type(screen.getByLabelText('Describe how to modify this artifact'), 'Add virtual memory cards');
    await user.click(screen.getByRole('button', { name: 'Update artifact' }));
    expect(onFollowUp).toHaveBeenLastCalledWith(
      expect.stringContaining('id: "os-deck", title: "OS Concepts"'),
    );
  });

  it('tracks multi-artifact responses and revision versions in canvas extraction', () => {
    const artifacts = extractArtifacts([
      {
        id: 'm1',
        conversationId: 'c1',
        role: 'assistant',
        content: '### TCP Flow\n```mermaid\nflowchart TD\nA-->B\n```\n```locallm-quiz\n{"id":"tcp-q","title":"TCP Quiz","questions":[{"id":"q1","type":"true_false","prompt":"TCP is reliable","answer":true}]}\n```',
        reasoning: '',
        status: 'complete',
        createdAt: 1,
      },
      {
        id: 'm2',
        conversationId: 'c1',
        role: 'assistant',
        content: '### TCP Flow\n```mermaid\nflowchart TD\nA-->B\nB-->Retry\n```',
        reasoning: '',
        status: 'complete',
        createdAt: 2,
      },
    ]);
    expect(artifacts).toHaveLength(3);
    expect(artifacts[0].kind).toBe('knowledge');
    expect(artifacts[0].version).toBe(1);
    expect(artifacts[2].groupKey).toBe(artifacts[0].groupKey);
    expect(artifacts[2].version).toBe(2);
  });

  it('validates, renders, and edits all 34 built-in templates across every template kind', async () => {
    const user = userEvent.setup();
    expect(SMART_TEMPLATES.length).toBe(34);

    // 1. Every built-in template passes strict Zod validation, fence parsing, and renders cleanly
    for (const def of SMART_TEMPLATES) {
      const schemaRes = TemplateArtifactSchema.safeParse(def.artifact);
      expect(schemaRes.success, `Schema failed for ${def.id}`).toBe(true);

      const fenceRes = parseKnowledgeFence('locallm-template', JSON.stringify(def.artifact), def.title);
      expect(fenceRes.ok, `Fence parse failed for ${def.id}`).toBe(true);

      const { unmount } = render(<TemplateArtifactView artifact={def.artifact} />);
      expect(screen.getByLabelText(`Editable template: ${def.title}`)).toBeInTheDocument();
      unmount();
    }

    // 2. Interactive Kanban status transitions
    const kanban = SMART_TEMPLATES.find((t) => t.artifact.templateKind === 'kanban')!;
    const onKanbanUpdate = vi.fn();
    const { unmount: unmountKanban } = render(
      <TemplateArtifactView artifact={kanban.artifact} onUpdateArtifact={onKanbanUpdate} />,
    );
    const firstCard = kanban.artifact.items[0];
    await user.selectOptions(screen.getByLabelText(`Status for ${firstCard.text}`), 'done');
    expect(onKanbanUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        items: expect.arrayContaining([expect.objectContaining({ id: firstCard.id, status: 'done' })]),
      }),
    );
    unmountKanban();

    // 3. Interactive Matrix cell editing
    const matrix = SMART_TEMPLATES.find((t) => t.artifact.rows && t.artifact.rows.length > 0)!;
    const onMatrixUpdate = vi.fn();
    const { unmount: unmountMatrix } = render(
      <TemplateArtifactView artifact={matrix.artifact} onUpdateArtifact={onMatrixUpdate} />,
    );
    const cellInput = screen.getByLabelText(`${matrix.artifact.columns![0]} row 1`);
    await user.clear(cellInput);
    await user.type(cellInput, 'Updated Cell');
    expect(onMatrixUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rows: expect.arrayContaining([expect.arrayContaining(['Updated Cell'])]),
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    const added = matrix.artifact.rows!.length + 1;
    expect(screen.getByLabelText(`${matrix.artifact.columns![0]} row ${added}`)).toBeVisible();
    await user.click(screen.getByRole('button', { name: `Remove row ${added}` }));
    expect(screen.queryByLabelText(`${matrix.artifact.columns![0]} row ${added}`)).toBeNull();
    unmountMatrix();
  });

  it('shows True/False wrong-choice state, humanized quiz badges, and reloads progress on artifact change', async () => {
    const user = userEvent.setup();
    const q1: QuizArtifact = {
      schemaVersion: 1,
      kind: 'quiz',
      id: 'quiz-reg-1',
      title: 'Regression Quiz',
      difficulty: 'beginner',
      questions: [
        {
          id: 'tf1',
          type: 'true_false',
          prompt: 'TCP is stateless.',
          answer: false,
          explanation: 'TCP maintains connection state.',
        },
        {
          id: 'm1',
          type: 'matching',
          prompt: 'Match protocols',
          pairs: [{ left: 'HTTP', right: 'Stateless web' }],
          explanation: 'HTTP is stateless.',
        },
      ],
    };
    const { rerender } = render(<QuizEngine artifact={q1} />);
    expect(screen.getByText('True / False')).toBeInTheDocument();
    expect(screen.getByText('Matching')).toBeInTheDocument();

    const trueBtn = screen.getByRole('button', { name: 'True' });
    await user.click(trueBtn);
    await user.click(screen.getByRole('button', { name: 'Check answers' }));
    expect(trueBtn.className).toContain('is-wrong-choice');
    expect(screen.getByRole('button', { name: 'False' }).className).toContain('is-answer');
    expect(screen.getByText('Expected: Stateless web')).toBeInTheDocument();

    const q2: QuizArtifact = {
      schemaVersion: 1,
      kind: 'quiz',
      id: 'quiz-reg-2',
      title: 'Fresh Quiz',
      difficulty: 'beginner',
      questions: [
        { id: 'f1', type: 'mcq', prompt: 'Pick one', options: ['First', 'Second'], answer: 0, explanation: '' },
      ],
    };
    rerender(<QuizEngine artifact={q2} />);
    expect(screen.getByText('Multiple choice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retake quiz' })).not.toBeInTheDocument();
  });

  it('honors cpu-scheduling fcfs parameter, syncs simulation params, and keeps template focus past 90 chars', async () => {
    const user = userEvent.setup();
    const sim: SimulationArtifact = {
      schemaVersion: 1,
      kind: 'simulation',
      id: 'cpu-fcfs',
      title: 'CPU Scheduler',
      simKind: 'cpu-scheduling',
      params: { algorithm: 'fcfs', processes: [{ name: 'P1', arrival: 0, burst: 3 }] },
    };
    render(<SimulationEngine artifact={sim} />);
    const policySelect = screen.getByLabelText('Scheduling policy') as HTMLSelectElement;
    expect(policySelect.value).toBe('fcfs');

    const cornell: TemplateArtifact = {
      schemaVersion: 1,
      kind: 'template',
      id: 'cornell-focus',
      title: 'Cornell Focus',
      templateKind: 'cornell',
      category: 'Education',
      sections: [
        {
          id: 's1',
          heading: 'Notes',
          fields: [{ label: 'Summary', value: 'x'.repeat(88) }],
        },
      ],
      items: [],
    };
    render(<TemplateArtifactView artifact={cornell} />);
    expect(screen.queryByLabelText('Add template item')).not.toBeInTheDocument();
    const summaryInput = screen.getByLabelText('Summary') as HTMLTextAreaElement;
    summaryInput.focus();
    await user.type(summaryInput, 'abcdef');
    expect(document.activeElement).toBe(summaryInput);
    expect(summaryInput.value.length).toBe(94);
  });

  it('supports keyboard navigation on FlashcardDeck and holds calm streaming state in KnowledgeArtifactBlock', async () => {
    const user = userEvent.setup();
    const deck: FlashcardsArtifact = {
      schemaVersion: 1,
      kind: 'flashcards',
      id: 'kb-deck',
      title: 'Keyboard Deck',
      cards: [
        { id: 'c1', front: 'First Card', back: 'First Back' },
        { id: 'c2', front: 'Second Card', back: 'Second Back' },
      ],
    };
    render(<FlashcardDeck artifact={deck} />);
    screen.getByRole('button', { name: /Question side/i }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByText('Second Card')).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByText('First Card')).toBeInTheDocument();

    render(
      <KnowledgeArtifactBlock
        language="mermaid"
        code={'flowchart TD\n  A-->B'}
        streaming
      />,
    );
    expect(screen.getByText('Building diagram…')).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
  });
});
