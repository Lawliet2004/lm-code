import { expect, it } from 'vitest';

it('loads the real Mermaid parser and validates a flowchart without a provider', async () => {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
  expect(await mermaid.parse('flowchart LR\n  A[Start] --> B[Done]')).toBeTruthy();
});
