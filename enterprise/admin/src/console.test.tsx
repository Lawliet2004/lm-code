import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Console } from './Console';

type Handler = (method: string, body: unknown, url: URL) => unknown;
let routes: Record<string, Handler>;
let calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[];
class Status { constructor(readonly status: number, readonly body: unknown) {} }

const me = (permissions: string[]) => ({
  user: { id: 'u1', email: 'ada@acme.test', name: 'Ada' }, organization: { id: 'o', name: 'Acme', slug: 'acme' }, roles: [], permissions, scoped: [], teams: [], deviceId: null, client: 'console', unreadNotifications: 2,
});

beforeEach(() => {
  history.replaceState(null, '', '/');
  localStorage.clear();
  calls = [];
  routes = { '/v1/overview': () => ({}) };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input, 'http://console.test');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ method: init.method!, path: input, body, headers: init.headers as Record<string, string> });
    const answer = routes[url.pathname]?.(init.method!, body, url) ?? new Status(404, { error: { code: 'not_found', message: `No route ${url.pathname}` } });
    return answer instanceof Status ? new Response(JSON.stringify(answer.body), { status: answer.status }) : new Response(JSON.stringify(answer));
  }));
});
const page = (path: string, permissions: string[]) => { routes['/v1/me'] = () => me(permissions); history.replaceState(null, '', path); return render(<Console />); };

describe('sign-in', () => {
  it('explains a refused sign-in and accepts a one-time code', async () => {
    const user = userEvent.setup();
    let signedIn = false;
    routes['/v1/me'] = () => (signedIn ? me([]) : new Status(401, { error: { code: 'unauthorized', message: 'Sign in.' } }));
    routes['/v1/auth/options'] = () => ({ organization: { name: 'Acme' }, connections: [{ id: 'c1', name: 'Okta' }], codes: true });
    routes['/v1/auth/code'] = () => { signedIn = true; return {}; };
    history.replaceState(null, '', '/sign-in?error=domainNotAllowed');
    render(<Console />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This email domain is not allowed');
    await user.type(screen.getByLabelText('Organization'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('link', { name: 'Sign in with Okta' })).toHaveAttribute('href', '/v1/auth/oidc/start?organization=acme&connection=c1');
    await user.type(screen.getByLabelText('One-time code'), 'synthetic-code');
    await user.click(screen.getByRole('button', { name: 'Use code' }));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeVisible();
    expect(location.pathname).toBe('/');
  });

  it('returns to the sign-in page when the session ends', async () => {
    page('/devices', []);
    routes['/v1/devices'] = () => new Status(401, { error: { code: 'unauthorized', message: 'Your session ended.' } });
    expect(await screen.findByLabelText('Organization')).toBeVisible();
  });
});

describe('navigation', () => {
  it('shows only pages the role includes', async () => {
    page('/audit-logs', ['members.read']);
    expect(await screen.findByText('Your role does not include this page.')).toBeVisible();
    const nav = screen.getByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'Members' })).toBeVisible();
    for (const hidden of ['Audit Logs', 'Policies', 'Budgets', 'Security Incidents']) expect(within(nav).queryByRole('link', { name: hidden })).toBeNull();
    expect(calls.some(call => call.path.startsWith('/v1/audit'))).toBe(false);
  });

  it('marks notifications as read up to the newest one', async () => {
    page('/', []);
    routes['/v1/notifications'] = () => [{ id: 9, title: 'A budget is at 80%', link: '/budgets', createdAt: '2026-01-01T00:00:00Z', readAt: null }];
    routes['/v1/notifications/read'] = () => ({});
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 2 new' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ method: 'POST', path: '/v1/notifications/read', body: { through: 9 } })));
    expect(await screen.findByRole('button', { name: 'Notifications, 0 new' })).toBeVisible();
  });
});

describe('pages', () => {
  it('says that a cost is unknown instead of showing zero', async () => {
    page('/usage', ['usage.read']);
    const row = { key: 'agent:codex', label: null, requests: 4, failed: 0, toolCalls: 0, inputTokens: null, outputTokens: null, cachedTokens: null, reasoningTokens: null, pricedMicros: null, estimatedMicros: null, unpriced: 4, unmeasured: 4, users: 1, projects: 0, averageLatencyMs: null, p95LatencyMs: null };
    routes['/v1/usage'] = (_method, _body, url) => (url.searchParams.get('group') === 'day' ? [] : [row]);
    routes['/v1/teams'] = () => [];
    const table = await screen.findByRole('region', { name: 'Usage' });
    expect(within(table).getAllByText('Unknown').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText('4 requests without a known cost')).toBeVisible();
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('never offers to approve your own request', async () => {
    page('/approvals', ['approvals.security']);
    const item = (id: string, requesterId: string, kind = 'dlp') => ({ id, kind, requesterId, requesterEmail: `${id}@acme.test`, summary: `Request ${id}`, reason: '', status: 'pending', decidedByEmail: null, decidedAt: null, decisionNote: '', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-04T00:00:00Z' });
    routes['/v1/approvals'] = () => [item('mine', 'u1'), item('other', 'u2'), item('money', 'u2', 'budget')];
    routes['/v1/approvals/other'] = () => ({});
    const table = await screen.findByRole('region', { name: 'Requests' });
    expect(within(table).getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    await userEvent.click(within(table).getByRole('button', { name: 'Approve' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ method: 'PUT', path: '/v1/approvals/other', body: { approve: true, note: '' } })));
  });

  it('sends the console header with every request and keeps a refused form open', async () => {
    const user = userEvent.setup();
    page('/budgets', ['budgets.read', 'budgets.manage']);
    routes['/v1/prices'] = routes['/v1/budgets/anomalies'] = routes['/v1/teams'] = () => [];
    routes['/v1/budgets'] = method => (method === 'POST' ? new Status(400, { error: { code: 'bad_request', message: 'Enter a larger limit.' } }) : []);
    await user.click(await screen.findByRole('button', { name: 'Add budget' }));
    await user.type(await screen.findByLabelText('Name'), 'Everyone');
    await user.type(screen.getByLabelText('Limit in US dollars'), '12.5');
    await user.click(screen.getByLabelText('Stop requests at the limit'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Enter a larger limit.');
    expect(calls.find(call => call.method === 'POST')?.body).toEqual({ name: 'Everyone', scope: 'organization', scopeValue: null, period: 'monthly', periodDays: null, limitMicros: 12_500_000, hard: true, blockUnmeasured: false, thresholds: [50, 80, 100], enabled: true });
    expect(calls.every(call => call.headers['x-lmcode-request'] === '1')).toBe(true);
  });
});
