// Examples use the same fenced payloads as assistant messages.
export const STUDY_TOOLS = [
  {
    label: 'Quiz',
    command: '/quiz',
    language: 'locallm-quiz',
    request: 'Create a five-question interactive quiz with explanations about',
    topic: 'the water cycle',
    example: JSON.stringify({
      id: 'sample-water-quiz',
      title: 'The water cycle',
      difficulty: 'beginner',
      questions: [
        {
          id: 'q1',
          type: 'mcq',
          prompt: 'Which process forms cloud droplets?',
          options: ['Evaporation', 'Condensation', 'Runoff'],
          answer: 1,
          explanation: 'Water vapor cools and condenses into tiny liquid drops.',
        },
        {
          id: 'q2',
          type: 'true_false',
          prompt: 'Water can evaporate below its boiling point.',
          answer: true,
          explanation:
            'Individual molecules can escape the surface of liquid water even at room temperature.',
        },
      ],
    }),
  },
  {
    label: 'Flashcards',
    command: '/flashcards',
    language: 'locallm-flashcards',
    request: 'Make eight flashcards with one idea per card about',
    topic: 'memory and learning',
    example: JSON.stringify({
      id: 'sample-memory-deck',
      title: 'How we learn',
      cards: [
        {
          id: 'c1',
          front: 'What is active recall?',
          back: 'Retrieving an answer from memory before looking at your notes.',
        },
        {
          id: 'c2',
          front: 'What is spaced practice?',
          back: 'Returning to material over several sessions separated by time.',
        },
        {
          id: 'c3',
          front: 'What is interleaving?',
          back: 'Mixing different kinds of problems so you have to choose the right approach.',
        },
      ],
    }),
  },
  {
    label: 'Diagram',
    command: '/diagram',
    language: 'mermaid',
    request: 'Explain each step in a labeled diagram of',
    topic: 'the water cycle',
    example:
      'flowchart LR\n  A[Surface water] -->|Evaporation| B[Water vapor]\n  B -->|Condensation| C[Clouds]\n  C -->|Precipitation| A',
  },
  {
    label: 'Data flow',
    command: '/flow',
    language: 'locallm-flow',
    request:
      'Draw an interactive data flow diagram. Label the data on each arrow and explain the inputs, processes, stores and outputs of',
    topic: 'a library lending system',
    example: JSON.stringify({
      id: 'sample-library',
      title: 'Borrowing a book',
      direction: 'TB',
      nodes: [
        { id: 'reader', label: 'Library member', kind: 'input' },
        {
          id: 'checkout',
          label: 'Check out book',
          kind: 'process',
          detail: 'Verify membership and availability',
        },
        { id: 'loans', label: 'Loan records', kind: 'database' },
        { id: 'receipt', label: 'Receipt', kind: 'output' },
      ],
      edges: [
        { from: 'reader', to: 'checkout', label: 'Member ID and book ID' },
        { from: 'checkout', to: 'loans', label: 'Loan details' },
        { from: 'checkout', to: 'receipt', label: 'Title and due date' },
      ],
    }),
  },
  {
    label: 'Chart',
    command: '/chart',
    language: 'locallm-chart',
    request:
      'Chart the following data interactively and explain the trend. Ask for missing data instead of inventing values.',
    topic: 'Example study minutes by day: Mon 20, Tue 35, Wed 25, Thu 40, Fri 50',
    example: JSON.stringify({
      id: 'sample-minutes',
      title: 'Study time this week',
      chartType: 'bar',
      dataOrigin: 'synthetic_demo',
      categories: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      yLabel: 'Minutes',
      series: [{ name: 'Study time', data: [20, 35, 25, 40, 50] }],
    }),
  },
  {
    label: 'Mind map',
    command: '/mindmap',
    language: 'mermaid',
    request: 'Make a mind map with examples for the main branches of',
    topic: 'research methods',
    example:
      'mindmap\n  root((Research methods))\n    Qualitative\n      Interviews\n      Observations\n    Quantitative\n      Experiments\n      Surveys\n    Mixed methods\n      Combine findings',
  },
] as const;
