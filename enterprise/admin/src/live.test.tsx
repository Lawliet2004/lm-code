import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Console, ROUTES } from './Console';

// Renders every page against a real server with a disposable database. Started
// by enterprise/scripts/live-check.sh as `LMCODE_LIVE="<address> <organization> <code>"`.
const live = process.env.LMCODE_LIVE?.split(' ');

describe.skipIf(!live)('with a real server', () => {
  const problems: string[] = [];
  let cookie = '';
  const native = globalThis.fetch;
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(path, { method, headers: { 'x-lmcode-request': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      const response = await native(live![0] + path, { ...init, headers: { ...(init.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      if (!response.ok && !(path === '/v1/me' && response.status === 401)) problems.push(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.clone().text()}`);
      return response;
    });
    await send('POST', '/v1/auth/code', { organization: live![1], code: live![2] });
    const department = await send('POST', '/v1/teams', { name: 'Engineering', description: '', department: true });
    const team = await send('POST', '/v1/teams', { name: 'Payments', description: '', department: false, parentId: department.id });
    await send('POST', '/v1/projects', { name: 'Checkout', description: '', teamId: team.id, matchers: ['github.com/acme/checkout'], classification: 'confidential' });
    const provider = await send('POST', '/v1/providers', { name: 'Upstream', api: 'openai', baseUrl: 'https://upstream.example/v1', credential: 'synthetic', enabled: true });
    await send('POST', '/v1/models', { providerId: provider.id, name: 'fast', enabled: true });
    await send('POST', '/v1/prices', { provider: 'api:openai', model: '*', inputMicros: 1_000_000, outputMicros: 2_000_000 });
    await send('POST', '/v1/resources', { kind: 'checklist', name: 'Review', description: '', category: 'quality', content: { items: ['Tests pass'] }, note: 'First' });
    await send('POST', '/v1/knowledge/sources', { name: 'Handbook', kind: 'upload', audience: ['organization'], classification: 'internal' });
  });
  afterAll(() => vi.unstubAllGlobals());

  const show = async (path: string) => {
    cleanup();
    history.replaceState(null, '', path);
    render(<Console />);
    await waitFor(() => expect(screen.queryAllByText('Loading…')).toHaveLength(0), { timeout: 10_000 });
    await screen.findByRole('navigation', { name: 'Administration' });
  };
  const settled = () => waitFor(() => { expect(document.querySelector('[aria-busy=true]')).toBeNull(); expect(screen.queryAllByText('Loading…')).toHaveLength(0); });

  it('has every section of the menu', () => {
    expect(ROUTES.map(route => route.label)).toEqual(['Overview', 'Organization', 'Members', 'Teams', 'Roles', 'Devices', 'AI Providers', 'Models', 'Policies', 'Data Protection', 'Security Incidents', 'Audit Logs', 'Usage Analytics', 'Budgets', 'Approvals', 'Shared Resources', 'Integrations', 'Deployment', 'Settings']);
  });

  it.each(ROUTES.map(route => [route.path, route.label] as const))('loads %s without an error', async (path, label) => {
    problems.length = 0;
    await show(path);
    expect(await screen.findByRole('heading', { level: 1, name: label === 'Overview' ? 'Overview' : new RegExp(label, 'i') })).toBeInTheDocument();
    await settled();
    for (const tab of screen.queryAllByRole('tab')) { await userEvent.click(tab); await settled(); }
    expect(problems).toEqual([]);
    expect(screen.queryAllByRole('alert').map(item => item.textContent)).toEqual([]);
  });

  it('creates, publishes and assigns a policy, and shows it as effective', async () => {
    const user = userEvent.setup();
    problems.length = 0;
    await show('/policies');
    await user.click(screen.getByRole('button', { name: 'Add policy' }));
    await user.type(screen.getByLabelText('Name'), 'Base rules');
    await user.selectOptions(screen.getByLabelText('Start from'), 'standard-enterprise');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Read what the template needs first.');
    await user.click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const publish = await screen.findByRole('button', { name: 'Publish version 1' });
    await waitFor(() => expect(publish).toBeEnabled());
    await user.click(publish);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published', { selector: '.ent-badge' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'All policies' }));
    await user.click(await screen.findByRole('tab', { name: 'Effective policy' }));
    expect((await screen.findAllByText('Tools: Computer control')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: 'Simulation' }));
    await user.selectOptions(screen.getByLabelText('Tool type'), 'computer');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/Managed by your organization \(Base rules/)).toBeInTheDocument();
    expect(problems).toEqual([]);
  });

  it('saves the forms of the other pages', async () => {
    const user = userEvent.setup();
    problems.length = 0;
    const submit = async (name: string) => { await user.click(within(screen.getByRole('dialog')).getByRole('button', { name })); };
    const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await show('/members');
    await user.click(screen.getByRole('button', { name: 'Invite member' }));
    await user.type(screen.getByLabelText('Email'), 'dev@acme.test');
    await submit('Create invitation');
    expect(await screen.findByRole('heading', { name: 'Invitation code' })).toBeInTheDocument();
    await show('/budgets');
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.type(await screen.findByLabelText('Name'), 'Monthly');
    await user.type(screen.getByLabelText('Limit in US dollars'), '100');
    await submit('Save');
    await closed();
    await show('/integrations');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await user.type(screen.getByLabelText('Name'), 'CI');
    await submit('Create');
    expect(await screen.findByRole('heading', { name: 'Copy it now' })).toBeInTheDocument();
    await show('/integrations');
    await user.click(screen.getByRole('button', { name: 'Add destination' }));
    await user.type(screen.getByLabelText('Name'), 'SIEM');
    await user.type(screen.getByLabelText('Address'), 'https://events.example/hook');
    await submit('Save');
    expect(await screen.findByRole('heading', { name: 'Signing secret' })).toBeInTheDocument();
    await show('/ai-providers');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await submit('Save');
    await closed();
    await show('/models');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await submit('Save');
    await closed();
    await show('/teams');
    for (const button of screen.getAllByRole('button', { name: 'Edit' })) { await user.click(button); await submit('Save'); await closed(); }
    await show('/roles');
    await user.click(screen.getByRole('button', { name: 'Add role' }));
    await user.type(screen.getByLabelText('Name'), 'Support');
    await user.click(screen.getAllByRole('checkbox')[0]);
    await submit('Save');
    await closed();
    await show('/settings');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    await show('/shared-resources');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await user.click(await screen.findByRole('button', { name: 'Submit for review' }));
    await user.click(within(screen.getAllByRole('dialog').pop()!).getByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('In review')).toBeInTheDocument();
    expect(problems).toEqual([]);
  });
});
