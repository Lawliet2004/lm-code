import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ConnectorView, SkillView } from '../lib/types';

const api = vi.hoisted(() => Object.fromEntries(['listConnectors', 'connectorTask', 'connectConnector', 'signInConnector', 'disconnectConnector', 'cancelConnectorSignIn', 'listSkills', 'installSkill', 'removeSkill', 'setSkillActive', 'readSkillFile', 'skillDependencies', 'skillUpdateStatus'].map(name => [name, vi.fn()])));
vi.mock('../lib/api', () => ({ api, nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
import { Connectors } from './Connectors';
import { serviceName } from './ServiceIcon';
import { Skills } from './Skills';

const service = (values: Partial<ConnectorView>): ConnectorView => ({ id: 'linear', description: 'Issues.', url: 'https://mcp.linear.app', authType: 'oauth', connected: false, hasCredential: false, tools: [], ...values });
const skill = (values: Partial<SkillView>): SkillView => ({ id: 'gh-fix-ci', description: 'Fix checks.', repo: 'org/repo', revision: 'abcdef1234567', sourcePath: 'ci', files: [{ path: 'SKILL.md', size: 1, sha256: 'x' }], installed: false, active: false, ...values });
beforeEach(() => { for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue(undefined); api.connectorTask.mockResolvedValue([]); });
const names = (title: string) => within(screen.getByRole('region', { name: title })).getAllByRole('listitem').map(item => item.querySelector('strong')?.textContent);

it('writes names the way they are written', () => {
  expect(['github', 'posthog', 'gh-fix-ci', 'mcp-builder', 'bright-data', 'notion-knowledge-capture', 'hyperframes-cli'].map(serviceName)).toEqual(['GitHub', 'PostHog', 'GitHub fix CI', 'MCP builder', 'Bright data', 'Notion knowledge capture', 'HyperFrames CLI']);
});

it('shows what is connected first and asks for a key only where one is needed', async () => {
  const user = userEvent.setup();
  api.listConnectors.mockResolvedValue([service({}), service({ id: 'tavily', authType: 'apiKey' }), service({ id: 'sentry', connected: true, hasCredential: true, tools: [{ name: 'find_issues', description: 'Finds issues', inputSchema: { type: 'object' } }] })]);
  api.connectConnector.mockResolvedValue(service({ id: 'tavily', authType: 'apiKey', connected: true, hasCredential: true }));
  render(<Connectors />);
  await waitFor(() => expect(names('Yours')).toEqual(['Sentry']));
  expect(names('Available')).toEqual(['Linear', 'Tavily']);
  await user.click(screen.getByRole('button', { name: 'Connect Tavily' }));
  expect(api.connectConnector).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText('API key for Tavily'), 'tvly-1{Enter}');
  expect(api.connectConnector).toHaveBeenCalledWith('tavily', 'tvly-1');
  await waitFor(() => expect(names('Yours')).toEqual(['Tavily', 'Sentry']));
  await user.click(screen.getByRole('button', { name: /^Sentry/ }));
  expect(screen.getByText('find_issues')).toBeInTheDocument();
  await user.type(screen.getByRole('searchbox', { name: 'Search connectors' }), 'nothing like it');
  expect(screen.getByText('Nothing matches “nothing like it”')).toBeInTheDocument();
});

it('lets a sign-in be cancelled while the browser is open', async () => {
  const user = userEvent.setup();
  let fail!: (reason: Error) => void;
  api.listConnectors.mockResolvedValue([service({})]);
  api.signInConnector.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  render(<Connectors />);
  await user.click(await screen.findByRole('button', { name: 'Sign in to Linear' }));
  await user.click(await screen.findByRole('button', { name: 'Cancel sign-in' }));
  expect(api.cancelConnectorSignIn).toHaveBeenCalled();
  fail(new Error('Sign-in was cancelled.'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in was cancelled.');
  expect(await screen.findByRole('button', { name: 'Sign in to Linear' })).toBeEnabled();
});

it('installs a skill, says what it still needs and shows its text', async () => {
  const user = userEvent.setup();
  api.listSkills.mockResolvedValueOnce([skill({})]).mockResolvedValue([skill({ installed: true })]);
  api.skillDependencies.mockResolvedValue([{ dependency: { kind: 'command', name: 'gh', detail: 'GitHub command line' }, satisfied: false, remedy: 'Install GitHub CLI.' }]);
  api.skillUpdateStatus.mockResolvedValue({ id: 'gh-fix-ci', installedRevision: 'a', catalogRevision: 'a', updateAvailable: false, intact: true, problem: null });
  api.readSkillFile.mockResolvedValue('---\nname: x\n---\n# Read the checks first');
  render(<Skills />);
  await user.click(await screen.findByRole('button', { name: 'Install GitHub fix CI' }));
  expect(await screen.findByText(/It still needs/)).toHaveTextContent('gh Install GitHub CLI.');
  expect(await screen.findByRole('heading', { name: 'Read the checks first' })).toBeInTheDocument();
  await user.click(screen.getByRole('switch', { name: 'Use GitHub fix CI' }));
  expect(api.setSkillActive).toHaveBeenCalledWith('gh-fix-ci', true);
});
