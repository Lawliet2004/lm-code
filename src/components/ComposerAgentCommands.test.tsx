import { render, screen, fireEvent, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import type { AgentCommands } from '../hooks/useAgentCommands';
import type { AgentCommand } from '../lib/types';
import { Chat } from './Chat';

const agent = (invocation: string, kind: AgentCommand['kind'] = 'command', description = ''): AgentCommand =>
  ({ name: invocation.slice(1), invocation, description, kind });

function setup(commands: Partial<AgentCommands>, harness = 'antigravity') {
  const send = vi.fn(async () => {}), load = vi.fn();
  const agentCommands: AgentCommands = { items: [], loading: false, error: '', load, ...commands };
  function Composer() {
    const [draft, setDraft] = useState('');
    return <Chat messages={[]} generating={false} ready loading={false} onCancel={vi.fn()} onConfigure={vi.fn()}
      draft={draft} onDraftChange={setDraft} activeHarness={harness} agentCommands={agentCommands} onSend={send} />;
  }
  render(<Composer />);
  const box = screen.getByRole('textbox', { name: 'Message' });
  const type = (value: string) => fireEvent.change(box, { target: { value } });
  const enter = () => fireEvent.keyDown(box, { key: 'Enter' });
  const options = () => within(screen.getByRole('listbox')).getAllByRole('option').map(item => item.querySelector('.kw-slash-cmd')?.textContent);
  return { box, type, enter, options, send, load };
}

it("offers the agent's commands first, without those LM Code would answer itself", () => {
  const { type, options, load } = setup({ items: [agent('/goal'), agent('/plan'), agent('/pongtest', 'skill')] });
  expect(load).not.toHaveBeenCalled();
  type('/');
  expect(load).toHaveBeenCalled();
  expect(options().slice(0, 2)).toEqual(['/goal', '/pongtest']);
  expect(options().filter(name => name === '/plan')).toHaveLength(1);
  expect(screen.getByText('LM Code')).toBeInTheDocument();
});

it('completes a command, and sends one that is typed in full as it is', () => {
  const { box, type, enter, send } = setup({ items: [agent('/goal'), agent('/compact')] });
  type('/go');
  enter();
  expect(box).toHaveValue('/goal ');
  expect(send).not.toHaveBeenCalled();
  type('/compact');
  enter();
  expect(send).toHaveBeenCalledWith('/compact');
});

it('writes skills the way the agent wants them, from either menu', () => {
  const { box, type, enter, options } = setup({ items: [agent('/review'), agent('$pdf:pdf', 'skill')] }, 'codex');
  type('/pdf');
  enter();
  expect(box).toHaveValue('$pdf:pdf ');
  type('Use $pd');
  fireEvent.click(box);
  expect(options()).toEqual(['$pdf:pdf']);
  enter();
  expect(box).toHaveValue('Use $pdf:pdf ');
});

it('says why the list is not there yet', () => {
  const waiting = setup({ loading: true });
  waiting.type('/goal');
  expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Loading the commands of antigravity');
});
