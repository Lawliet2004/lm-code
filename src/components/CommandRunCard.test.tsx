import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CommandRunCard } from './CommandRunCard';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: {
    getArtifact: vi.fn(),
  },
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const openInspector = () => fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);

it('renders web search as a compact searched-the-web card with sources', () => {
  render(
    <CommandRunCard
      toolName="web_search"
      status="completed"
      arguments={{ question: 'fusion yield 2024' }}
      structuredResult={JSON.stringify({
        answer: 'Laser fusion experiments reported a scientific yield above one.',
        sources: {
          S1: { title: 'NIF result', url: 'https://example.com/nif' },
          S2: { title: 'Nature paper', url: 'https://example.com/nature' },
        },
      })}
    />
  );
  expect(screen.getByText('Searched the web')).toBeInTheDocument();
  expect(screen.getByText('fusion yield 2024')).toBeInTheDocument();
  fireEvent.click(screen.getByText('fusion yield 2024'));
  expect(screen.getByText('2 results')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'NIF result' })).toHaveAttribute('href', 'https://example.com/nif');
  expect(document.querySelector('.web-answer-excerpt')).toHaveTextContent('scientific yield above one');
});

it('shows one running title with the command and real output', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="cargo test"
      status="running"
      stdout="Compiling test..."
    />
  );
  expect(screen.getByTestId('status-running')).toHaveTextContent(/^cargo test$/);
  expect(screen.getByTestId('status-running').firstElementChild).toHaveClass('activity-sweep');
  expect(screen.getByText('cargo test')).toBeInTheDocument();
  expect(screen.queryByText('Compiling test...')).toBeNull();
  expect(screen.getByLabelText('Running cargo test').querySelector('.activity-chevron')).toBeInTheDocument();
  openInspector();
  expect(screen.getByText('Compiling test...')).toBeInTheDocument();
});

it('keeps live logs inside the inspector and removes the sweep on completion', () => {
  const props = { toolName: 'shell_run', command: 'npm test', arguments: { command: 'npm test' } };
  const view = render(<CommandRunCard {...props} status="running" />);
  const row = screen.getByTestId('command-run-card');
  expect(row).not.toHaveAttribute('open');
  expect(screen.queryByTestId('terminal-viewport')).not.toBeInTheDocument();

  view.rerender(<CommandRunCard {...props} status="running" stdout="Running unit tests" />);
  expect(row).not.toHaveAttribute('open');
  expect(screen.queryByText('Running unit tests')).toBeNull();
  openInspector();
  expect(row).toHaveAttribute('open');
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('Running unit tests');

  view.rerender(<CommandRunCard {...props} status="completed" stdout="Tests finished" exitCode={0} />);
  expect(screen.queryByTestId('status-running')).not.toBeInTheDocument();
  expect(row).toHaveAttribute('open');
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('Tests finished');
});

it('uses honest verbs for pending, running, denied, and completed file edits', () => {
  const view = render(<CommandRunCard toolName="workspace_edit_file" status="awaiting_approval" arguments={{ path: 'app.ts' }} />);
  expect(screen.getByTestId('status-awaiting')).toBeInTheDocument();
  expect(screen.getByLabelText('Edit app.ts')).toBeInTheDocument();
  expect(screen.queryByLabelText('Edited app.ts')).not.toBeInTheDocument();
  view.rerender(<CommandRunCard toolName="workspace_edit_file" status="running" arguments={{ path: 'app.ts' }} />);
  expect(screen.getByLabelText('Editing app.ts')).toBeInTheDocument();
  view.rerender(<CommandRunCard toolName="workspace_edit_file" status="failed" decision="denied" arguments={{ path: 'app.ts' }} />);
  expect(screen.getByLabelText('Edit app.ts')).toBeInTheDocument();
  expect(screen.getByTestId('status-denied')).toBeInTheDocument();
  view.rerender(<CommandRunCard toolName="workspace_edit_file" status="completed" arguments={{ path: 'app.ts' }} />);
  expect(screen.getByLabelText('Edited app.ts')).toBeInTheDocument();
});

it('names what happened to the file instead of calling every change an edit', () => {
  const view = render(<CommandRunCard toolName="write_file" status="running" arguments={{ path: 'src/new.ts' }} />);
  expect(screen.getByLabelText('Writing src/new.ts')).toBeInTheDocument();
  view.rerender(<CommandRunCard toolName="write_file" status="completed" change="create" arguments={{ path: 'src/new.ts' }} />);
  expect(screen.getByLabelText('Created src/new.ts')).toBeInTheDocument();
  view.rerender(<CommandRunCard toolName="workspace_delete_file" status="awaiting_approval" arguments={{ path: 'old.ts' }} />);
  expect(screen.getByLabelText('Delete old.ts')).toBeInTheDocument();
  view.unmount();
  render(<CommandRunCard toolName="move_file" status="completed" change="move" arguments={{ path: 'a.ts', destination: 'b.ts' }}
    edits={[{ path: 'b.ts', kind: 'create', diff: '@@ -0,0 +1 @@\n+a' }, { path: 'a.ts', kind: 'delete', diff: '@@ -1 +0,0 @@\n-a' }]} />);
  expect(screen.getByLabelText('Moved a.ts → b.ts')).toBeInTheDocument();
  expect(screen.queryByText('+1')).not.toBeInTheDocument();
});

it('reads long durations in minutes', () => {
  render(<CommandRunCard toolName="shell_run" command="npm test" status="completed" exitCode={0} durationMs={125_300} />);
  expect(screen.getByText('2m 5s')).toBeInTheDocument();
});

it('renders exit 0 badge on successful command execution', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="npm test"
      status="completed"
      exitCode={0}
      stdout="All tests passed"
      durationMs={1250}
    />
  );
  expect(screen.getByTestId('status-exit-0')).toBeInTheDocument();
  expect(screen.getByText('Exit 0')).toBeInTheDocument();
  expect(screen.getByText('1.3s')).toBeInTheDocument();
});

it('renders exit 1 badge on failed command execution', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="python script.py"
      status="failed"
      exitCode={1}
      stderr="Traceback (most recent call last)"
    />
  );
  expect(screen.getByTestId('status-exit-1')).toBeInTheDocument();
  expect(screen.getByText('Exit 1')).toBeInTheDocument();
});

it('parses ANSI colors and formats styled spans in terminal viewport', () => {
  // \x1b[32m is green, \x1b[31m is red, \x1b[0m is reset
  const ansiText = '\x1b[32mPASS\x1b[0m test_parser\n\x1b[31mFAIL\x1b[0m test_stream';
  render(
    <CommandRunCard
      toolName="execute_command"
      command="test-runner"
      status="running"
      stdout={ansiText}
    />
  );
  openInspector();
  const passSpan = screen.getByText('PASS');
  expect(passSpan).toBeInTheDocument();
  expect(passSpan).toHaveStyle({ color: 'var(--terminal-green, #10b981)' });

  const failSpan = screen.getByText('FAIL');
  expect(failSpan).toBeInTheDocument();
  expect(failSpan).toHaveStyle({ color: 'var(--terminal-red, #ef4444)' });
});

it('renders unified diff view with add and delete lines highlighted', async () => {
  const diff = '--- a/file.txt\n+++ b/file.txt\n@@ -1,2 +1,2 @@\n-old line\n+new line';
  render(
    <CommandRunCard
      toolName="edit_file"
      environment="Workspace"
      status="running"
      diff={diff}
    />
  );
  openInspector();
  expect(screen.getByText('+1')).toHaveClass('diff-added');
  expect(screen.getByText('−1')).toHaveClass('diff-removed');
  expect(screen.getByTestId('diff-viewport')).toBeInTheDocument();
  expect(screen.getByTestId('diff-viewport').querySelector('.diff-line.del .diff-content')).toHaveTextContent('-old line');
  expect(screen.getByTestId('diff-viewport').querySelector('.diff-line.add .diff-content')).toHaveTextContent('+new line');
});

it('totals multi-file changes and keeps the individual counts in the expanded row', () => {
  render(<CommandRunCard toolName="apply_patch" status="completed" edits={[
    { path: 'a.ts', kind: 'edit', diff: '@@ -1 +1 @@\n-before\n+after' },
    { path: 'b.ts', kind: 'edit', diff: '@@ -1 +1 @@\n-old\n+new' },
  ]} />);
  expect(screen.getByText('+2')).toHaveClass('diff-added');
  expect(screen.getByText('−2')).toHaveClass('diff-removed');
  openInspector();
  expect(screen.getAllByText('+1')).toHaveLength(2);
  expect(screen.getAllByText('−1')).toHaveLength(2);
});

it('supports folding long outputs exceeding 30 lines', () => {
  const longOutput = Array.from({ length: 45 }, (_, i) => `log line ${i + 1}`).join('\n');
  render(
    <CommandRunCard
      toolName="execute_command"
      command="dump-logs"
      status="completed"
      stdout={longOutput}
    />
  );
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  expect(screen.getByText('Show all 45 lines')).toBeInTheDocument();
  expect(screen.getByText('log line 1')).toBeInTheDocument();
  expect(screen.queryByText('log line 35')).not.toBeInTheDocument();

  fireEvent.click(screen.getByText('Show all 45 lines'));
  expect(screen.getByText('Show fewer lines')).toBeInTheDocument();
  expect(screen.getByText('log line 35')).toBeInTheDocument();
});

it('copies combined output to clipboard', async () => {
  const writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, {
    clipboard: {
      writeText: writeTextMock,
    },
  });

  render(
    <CommandRunCard
      toolName="execute_command"
      command="echo hello"
      status="running"
      stdout="hello world"
    />
  );
  openInspector();
  const copyBtn = screen.getByTitle('Copy terminal output');
  fireEvent.click(copyBtn);
  expect(writeTextMock).toHaveBeenCalledWith('hello world');
  expect(await screen.findByText('Copied')).toBeInTheDocument();
});

it('inspects bounded artifact content on demand', async () => {
  vi.mocked(api.getArtifact).mockResolvedValueOnce({
    id: 'art-cmd-1',
    conversationId: 'chat',
    runId: 'run-1',
    mimeType: 'text/plain',
    sizeBytes: 2048,
    toolName: 'execute_command',
    sha256: 'xyz',
    content: 'Full unabridged terminal output',
    createdAt: 0,
  });

  render(
    <CommandRunCard
      toolName="execute_command"
      command="long-command"
      status="completed"
      artifactId="art-cmd-1"
      originalBytes={2048}
    />
  );

  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  expect(screen.getByText(/Full result captured in artifact/)).toBeInTheDocument();
  expect(screen.getByText('art-cmd-1')).toBeInTheDocument();
  expect(screen.getByText('(2.0 KB)')).toBeInTheDocument();

  const inspectBtn = screen.getByRole('button', { name: 'Inspect artifact' });
  fireEvent.click(inspectBtn);

  await waitFor(() => expect(api.getArtifact).toHaveBeenCalledWith('art-cmd-1'));
  expect(await screen.findByText('Full unabridged terminal output')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Loaded' })).toBeInTheDocument();
});

it('renders code tab and switches to inspect source code', () => {
  render(
    <CommandRunCard
      toolName="run_code"
      language="python"
      code={"print('running python snippet')\nexit(0)"}
      status="completed"
      exitCode={0}
      stdout="running python snippet"
    />
  );
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  const codeTab = screen.getByRole('button', { name: 'Code' });
  expect(codeTab).toBeInTheDocument();
  fireEvent.click(codeTab);
  const viewport = screen.getByTestId('code-viewport');
  expect(viewport).toHaveTextContent("print('running python snippet')");
  // Syntax highlighting marks the builtins distinctly inside the block.
  expect(viewport.querySelector('.hljs-built_in')).toHaveTextContent('print');
});

it('renders structured result separately from logs with outcome status', () => {
  render(
    <CommandRunCard
      toolName="run_code"
      language="python"
      status="completed"
      exitCode={0}
      stdout="log line"
      resultStatus="ok"
      envelopeStatus="success"
      structuredResult={'{\n  "answer": 42\n}'}
    />
  );
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  fireEvent.click(screen.getByText('Execution details'));
  expect(screen.getByTestId('result-status')).toHaveTextContent('Result: ok');
  expect(screen.getByTestId('result-status')).toHaveTextContent('Result: ok · success');
  const resultViewport = screen.getByTestId('result-viewport');
  expect(resultViewport).toHaveTextContent('"answer": 42');
  expect(resultViewport.querySelector('.hljs-attr')).toHaveTextContent('"answer"');
  fireEvent.click(screen.getByRole('button', { name: 'Output' }));
  expect(screen.getByText('log line')).toBeInTheDocument();
});

it('leads with the timeout message and keeps output-free runs compact', () => {
  const command = 'sleep 100';
  render(<CommandRunCard toolName="shell_run" status="failed" command={command} arguments={{ command }}
    durationMs={440.245288} error="The command exceeded its time limit." errorCode="timeout"
    resultStatus="not_requested" envelopeStatus="failure" />);
  expect(screen.getByTestId('status-failed')).toHaveTextContent('Timed out');
  // The row states the reason; the log stays closed until asked for.
  expect(screen.getByTestId('command-run-card')).not.toHaveAttribute('open');
  expect(screen.getByText('The command exceeded its time limit.')).toHaveClass('activity-reason');
  openInspector();
  expect(screen.getByText('440ms')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('The command exceeded its time limit.');
  expect(screen.queryByRole('button', { name: 'Output' })).not.toBeInTheDocument();
  expect(screen.getByTestId('result-status')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Parameters' }));
  expect(screen.getByText('command')).toBeVisible();
});

it('previews a multiline command before expansion and copies the exact input', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  const multilineCmd = "git status\ngit diff\nnpm test";
  render(
    <CommandRunCard
      toolName="execute_command"
      command={multilineCmd}
      status="completed"
    />
  );
  const card = screen.getByTestId('command-run-card');
  expect(card.querySelector('.command-preview')?.textContent).toBe(multilineCmd);
  fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
  expect(writeText).toHaveBeenCalledWith(multilineCmd);
  expect(await screen.findByRole('button', { name: 'Command copied' })).toBeVisible();
  expect(card).not.toHaveAttribute('open');
});


it('reports failed structured validation even when the process exited zero', () => {
  render(<CommandRunCard toolName="execute_command" command="produce report" status="failed" isError exitCode={0} error="Expected result missing" />);
  expect(screen.getByTestId('status-failed')).toHaveTextContent('Failed');
  expect(screen.queryByText('finished')).not.toBeInTheDocument();
  expect(screen.getByText('Exit 0')).toBeInTheDocument();
});

it('renders stderr as a separate labelled channel without implying failure', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="npm install"
      status="completed"
      exitCode={0}
      stdout="added 3 packages"
      stderr="npm warn deprecated pkg@1.0.0"
    />
  );
  expect(screen.getByTestId('status-exit-0')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('command-run-card').querySelector('summary')!);
  const viewport = screen.getByTestId('terminal-viewport');
  const channels = viewport.querySelectorAll('.output-channel');
  expect(channels).toHaveLength(2);
  expect(channels[0]).toHaveClass('channel-stdout');
  expect(channels[1]).toHaveClass('channel-stderr');
  expect(channels[1]).toHaveTextContent('npm warn deprecated pkg@1.0.0');
  // stderr alone did not change the successful exit status.
  expect(screen.queryByTestId('status-failed')).toBeNull();
});

it('shows only a stderr channel when the command produced no stdout', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="fail-check"
      status="failed"
      exitCode={2}
      stderr="error: missing file"
    />
  );
  openInspector();
  const channels = screen.getByTestId('terminal-viewport').querySelectorAll('.output-channel');
  expect(channels).toHaveLength(1);
  expect(channels[0]).toHaveClass('channel-stderr');
  expect(channels[0]).toHaveTextContent('error: missing file');
});

it('strips unsupported escape sequences instead of rendering them literally', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="cursor-app"
      status="running"
      stdout={'\x1b[?25lhidden cursor\x1b[2Jdone'}
    />
  );
  openInspector();
  const viewport = screen.getByTestId('terminal-viewport');
  expect(viewport).toHaveTextContent('hidden cursordone');
  expect(viewport.textContent).not.toContain('?25l');
  expect(viewport.textContent).not.toContain('[2J');
});

it('keeps color state across lines and resolves progress rewrites', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="build"
      status="running"
      stdout={'Progress: 10%\rProgress: 80%\n\x1b[31merror summary'}
    />
  );
  openInspector();
  const viewport = screen.getByTestId('terminal-viewport');
  expect(viewport).toHaveTextContent('Progress: 80%');
  expect(viewport.textContent).not.toContain('10%');
  const err = screen.getByText('error summary');
  expect(err).toHaveStyle({ color: 'var(--terminal-red, #ef4444)' });
});

it('reveals a jump-to-latest button after the user scrolls away', () => {
  const longOutput = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
  render(
    <CommandRunCard
      toolName="execute_command"
      command="tail-log"
      status="running"
      stdout={longOutput}
    />
  );
  openInspector();
  const viewport = screen.getByTestId('terminal-viewport');
  expect(screen.queryByRole('button', { name: 'Jump to latest output' })).toBeNull();
  // Simulate the user scrolling up: jsdom defaults scrollHeight 0, so mock it.
  Object.defineProperty(viewport, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(viewport, 'clientHeight', { value: 200, configurable: true });
  viewport.scrollTop = 0;
  fireEvent.scroll(viewport);
  const jump = screen.getByRole('button', { name: 'Jump to latest output' });
  fireEvent.click(jump);
  expect(viewport.scrollTop).toBe(2000);
  expect(screen.queryByRole('button', { name: 'Jump to latest output' })).toBeNull();
});

it('labels interrupted runs with a neutral badge', () => {
  render(
    <CommandRunCard
      toolName="execute_command"
      command="long-build"
      status="interrupted"
      stdout="partial output"
    />
  );
  expect(screen.getByTestId('status-interrupted')).toBeInTheDocument();
  expect(screen.getByText('Stopped · outcome unknown')).toBeInTheDocument();
});

it('shows the most recent 2000 lines when expanded and keeps the full copy available', () => {
  const output = Array.from({ length: 2100 }, (_, i) => `record ${i + 1}`).join('\n');
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  const { container } = render(<CommandRunCard toolName="execute_command" status="running" stdout={output} />);
  openInspector();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 2100 lines' }));
  expect(container.querySelectorAll('.terminal-line')).toHaveLength(2000);
  expect(screen.getByText('record 2100')).toBeInTheDocument();
  expect(screen.queryByText('record 100')).toBeNull();
  expect(screen.getByText('Showing the last 2000 of 2100 lines')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Earlier lines' }));
  expect(screen.getByText('record 1')).toBeVisible();
  expect(screen.getByText('record 100')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Jump to latest output' }));
  expect(screen.getByText('record 2100')).toBeVisible();
  fireEvent.click(screen.getByTitle('Copy terminal output'));
  expect(writeText).toHaveBeenCalledWith(output);
});
it('states a failure on the row without opening it or adding a stop control', () => {
  const view = render(<CommandRunCard toolName="execute_command" command="test" status="running" />);
  expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull();
  const row = screen.getByTestId('command-run-card');
  (row as HTMLDetailsElement).open = false;
  fireEvent(row, new Event('toggle'));
  view.rerender(<CommandRunCard toolName="execute_command" command="test" status="failed" exitCode={2} error="Test failed" />);
  expect(row).not.toHaveAttribute('open');
  expect(screen.getByText('Test failed')).toHaveClass('activity-reason');
});
it('does not infer a search count from arbitrary log lines', () => {
  render(<CommandRunCard toolName="search_files" status="completed" stdout="Scanning…\nDone" />);
  expect(screen.queryByText('2 results')).toBeNull();
});

it('shows the live tail and freezes the visible lines while reading older output', () => {
  const output = Array.from({ length: 60 }, (_, i) => `entry ${i + 1}`).join('\n');
  const view = render(<CommandRunCard toolName="execute_command" status="running" stdout={output} />);
  openInspector();
  expect(screen.getByText('entry 60')).toBeInTheDocument();
  expect(screen.queryByText('entry 1')).toBeNull();
  const viewport = screen.getByTestId('terminal-viewport');
  Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2000 });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 200 });
  viewport.scrollTop = 100; fireEvent.scroll(viewport);
  view.rerender(<CommandRunCard toolName="execute_command" status="running" stdout={`${output}\nentry 61`} />);
  expect(screen.queryByText('entry 61')).toBeNull();
  expect(viewport.scrollTop).toBe(100);
  // Completion must not strand the frozen window when Latest resumes following.
  view.rerender(<CommandRunCard toolName="execute_command" status="completed" stdout={`${output}\nentry 61`} />);
  fireEvent.click(screen.getByRole('button', { name: 'Jump to latest output' }));
  expect(screen.getByText('entry 61')).toBeInTheDocument();
});

it('defers completed command contents until inspection and preserves them on collapse', () => {
  const stdout = `hidden start\n${'record\n'.repeat(3000)}Progress: 10%\rProgress: 80%\n\x1b[32mTESTS PASSED\x1b[0m\n`;
  const view = render(<CommandRunCard toolName="execute_command" command="cargo test" status="completed" stdout={stdout} stderr="warning: slow test" />);
  expect(screen.queryByTestId('terminal-viewport')).toBeNull();
  expect(screen.queryByText('TESTS PASSED')).toBeNull();
  expect(screen.queryByText('warning: slow test')).toBeNull();
  const summary = screen.getByTestId('command-run-card').querySelector('summary')!;
  fireEvent.click(summary);
  const viewport = screen.getByTestId('terminal-viewport');
  fireEvent.click(screen.getByRole('button', { name: /Show all/ }));
  expect(viewport).toHaveTextContent('TESTS PASSED');
  expect(viewport).toHaveTextContent('Progress: 80%');
  expect(viewport).toHaveTextContent('warning: slow test');
  expect(viewport).not.toHaveTextContent(/hidden start|Progress: 10%|\[32m/);
  fireEvent.click(summary);
  view.rerender(<CommandRunCard toolName="execute_command" command="cargo test" status="completed" stdout={stdout} stderr="warning: slow test" />);
  expect(screen.getByTestId('terminal-viewport')).toBe(viewport);
});

it('shows the exact Antigravity command for review even without terminal output', () => {
  const command = 'echo "$HOME"\npwd';
  render(<CommandRunCard toolName="Run command" environment="Antigravity" arguments={{ acpKind: 'execute', CommandLine: command }} status="completed" />);
  expect(screen.getByTestId('command-run-card')).toHaveAttribute('data-kind', 'command');
  openInspector();
  expect(screen.getByLabelText('bash source').textContent).toBe(command);
  expect(screen.getByRole('button', { name: 'Command' })).toHaveAttribute('aria-pressed', 'true');
});

it('renders Codex web actions with deduplicated, validated source links and readable snippets', () => {
  render(<CommandRunCard toolName="webSearch" environment="Codex" arguments={{ action: { type: 'search', queries: ['A', 'B'] } }}
    status="completed" structuredResult={JSON.stringify({ sources: [
      { url: 'https://example.com/docs', title: 'Guide', snippet: 'Release notes' },
      { url: 'https://example.com/docs#start' }, { url: 'javascript:alert(0)' },
    ] })} />);
  expect(screen.getByText('A · B')).toBeInTheDocument();
  openInspector();
  expect(screen.getByText('1 result')).toBeInTheDocument();
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Guide' })).toHaveAttribute('href', 'https://example.com/docs#start');
  expect(screen.getByText('Release notes')).toBeVisible();
});

it('reports copy failures outside a closed command disclosure', async () => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('unavailable')) } });
  render(<CommandRunCard toolName="commandExecution" command="cargo test" status="completed" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByTestId('command-run-card')).not.toHaveAttribute('open');
});

it('keeps terminal lines stable across chunk boundaries, rewrites, and a moving tail', () => {
  const props = { status: 'running' as const, toolName: 'Bash', command: 'build' };
  const view = render(<CommandRunCard {...props} stdout={'one\ntwo\nthree\nfour\nfive\n10%'} />);
  openInspector();
  const second = screen.getByText('two');
  const progress = screen.getByText('10%');
  view.rerender(<CommandRunCard {...props} stdout={'one\ntwo\nthree\nfour\nfive\n10%\r80%\ndone'} />);
  expect(screen.getByText('two')).toBe(second);
  expect(screen.getByText('80%')).toBe(progress);
  expect(screen.getByText('one')).toBeInTheDocument();
  expect(screen.getByTestId('terminal-viewport').querySelectorAll('.terminal-cursor')).toHaveLength(1);
  view.rerender(<CommandRunCard {...props} status="interrupted" stdout="partial log" />);
  expect(view.container.querySelector('.terminal-cursor, .activity-sweep')).toBeNull();
});

it('pauses only the live motion offscreen and detaches observers at completion', () => {
  const callbacks: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof callbacks[number]) { callbacks.push(callback); }
    observe() {}
    disconnect = disconnect;
  });
  try {
    const view = render(<CommandRunCard status="running" toolName="Edit" arguments={{ file_path: 'src/main.ts' }} />);
    const label = screen.getByTestId('status-running').firstElementChild as HTMLElement;
    expect(label).toHaveTextContent('Editing src/main.ts');
    callbacks[0]([{ isIntersecting: false }]);
    expect(label.style.animationPlayState).toBe('paused');
    callbacks[0]([{ isIntersecting: true }]);
    expect(label.style.animationPlayState).toBe('running');
    view.rerender(<CommandRunCard status="completed" toolName="Edit" arguments={{ file_path: 'src/main.ts' }} />);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(view.container.querySelector('.activity-sweep')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

it('uses a live terminal glyph and distinguishes a successful silent shell from pending output', () => {
  const view = render(<CommandRunCard status="running" toolName="shell_run" command="npm test" />);
  expect(view.container.querySelector('.trace-icon-command[data-live] .terminal-icon-caret')).toBeInTheDocument();
  expect(screen.queryByText('Success')).toBeNull();
  view.rerender(<CommandRunCard status="completed" toolName="shell_run" command="npm test" exitCode={0} />);
  expect(view.container.querySelector('.trace-icon-command[data-live]')).toBeNull();
  openInspector();
  expect(screen.getByTestId('terminal-viewport')).toHaveTextContent('$npm test');
  expect(screen.getByText('No output')).toBeVisible();
  expect(screen.getByText('Success')).toBeVisible();
});

it('stops a running process from the bar of its own output', () => {
  const onStopProcess = vi.fn();
  const view = render(<CommandRunCard toolName="shell_run" status="running" command="npm run dev" stdout="ready" arguments={{ command: 'npm run dev' }} onStopProcess={onStopProcess} />);
  fireEvent.click(view.container.querySelector('summary')!);
  const stop = screen.getByRole('button', { name: 'Stop process' });
  expect(stop.closest('.terminal-actions-bar')).not.toBeNull();
  fireEvent.click(stop);
  expect(onStopProcess).toHaveBeenCalledTimes(1);
  view.rerender(<CommandRunCard toolName="shell_run" status="completed" command="npm run dev" stdout="ready" exitCode={0} arguments={{ command: 'npm run dev' }} onStopProcess={onStopProcess} />);
  expect(screen.queryByRole('button', { name: 'Stop process' })).toBeNull();
});
