import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { PermissionRulesSettings } from '../components/PermissionRulesSettings';
import { ApprovalDialog } from '../components/ToolControls';
import { commandPattern, setRuleSuggestion, suggestRule } from './ruleSuggestion';
import type { ToolApproval } from './types';

const calls = vi.hoisted(() => ({ listPermissionRules: vi.fn(async () => [{ action: 'path', resource: '**/.env*', effect: 'deny' }]), savePermissionRules: vi.fn(async () => {}), tryPermissionRules: vi.fn() }));
vi.mock('./api', async original => ({ ...await original<object>(), nativeAvailable: true, api: calls }));
const request = (name: string, args: Record<string, unknown>, more: Partial<ToolApproval> = {}): ToolApproval => ({ id: 'a', connector: 'Workspace', name, arguments: args, ...more });
beforeEach(() => { vi.clearAllMocks(); setRuleSuggestion(null); });

it('widens only commands that are run again and again', () => {
  const pairs: [string, string][] = [
    ['npm test -- cart', 'npm test *'], ['npm run build', 'npm run build *'], ['cargo test --lib x', 'cargo test *'], ['git commit -m "Fix it"', 'git commit *'], ['eslint src', 'eslint *'], ['make check', 'make check *'],
  ];
  for (const [line, pattern] of pairs) expect(commandPattern(line)).toBe(pattern);
  for (const exact of ['git push origin main', 'npm install left-pad', 'rm -rf dist', 'npm test && rm x', 'curl https://x', 'gh pr merge 3', 'npm test > log', 'npm run', 'python x.py', 'FOO=1 npm test']) expect(commandPattern(exact)).toBe(exact);
});

it('suggests what the request is about, for every way of asking', () => {
  expect(suggestRule(request('shell_run', { command: 'cargo test' }))?.rule).toEqual({ action: 'command', resource: 'cargo test *', effect: 'allow' });
  expect(suggestRule(request('Bash', { command: 'git push' }), { fromAgent: true })?.rule.resource).toBe('git push');
  expect(suggestRule(request('Edit', { file_path: '/work/src/a.ts', old_string: 'a', new_string: 'b' }), { root: '/work', fromAgent: true })?.rule).toEqual({ action: 'path', resource: 'src/a.ts', effect: 'allow' });
  expect(suggestRule(request('web_fetch', { url: 'https://docs.rs/serde' }))?.rule).toEqual({ action: 'host', resource: 'docs.rs', effect: 'allow' });
  expect(suggestRule(request('mcp__github__list', {}))?.rule).toEqual({ action: 'tool', resource: 'mcp__github__list', effect: 'allow' });
  expect(suggestRule(request('ask_user', { question: 'Which?' }, { kind: 'ask_user' }))).toBeNull();
});

it('takes the person to the rules page without saving or answering anything', async () => {
  const onMakeRule = vi.fn(), onResolve = vi.fn();
  render(<ApprovalDialog request={request('shell_run', { command: 'npm test -- cart' })} onMakeRule={onMakeRule} onResolve={onResolve} />);
  await userEvent.click(screen.getByRole('button', { name: 'Make a rule…' }));
  expect(onMakeRule.mock.calls[0][0].rule.resource).toBe('npm test *');
  expect(onResolve).not.toHaveBeenCalled();
  expect(calls.savePermissionRules).not.toHaveBeenCalled();
});

it('saves the offered rule only when asked to, after the rules that exist', async () => {
  setRuleSuggestion({ rule: { action: 'command', resource: 'npm test *', effect: 'allow' }, from: 'Run npm test' });
  render(<PermissionRulesSettings />);
  const pattern = await screen.findByRole('textbox', { name: 'Pattern of the new rule' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save rule' })).toBeEnabled());
  expect(calls.savePermissionRules).not.toHaveBeenCalled();
  fireEvent.change(pattern, { target: { value: 'npm test -- cart' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save rule' }));
  expect(calls.savePermissionRules).toHaveBeenCalledWith([{ action: 'path', resource: '**/.env*', effect: 'deny' }, { action: 'command', resource: 'npm test -- cart', effect: 'allow' }]);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'New rule from a request' })).toBeNull());
  act(() => setRuleSuggestion({ rule: { action: 'tool', resource: 'x', effect: 'allow' }, from: 'X' }));
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(calls.savePermissionRules).toHaveBeenCalledTimes(1);
});
