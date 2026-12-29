import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  enterpriseStatus: vi.fn(), answer: vi.fn(), on: vi.fn(), messages: vi.fn(), share: vi.fn(), request: vi.fn(),
  signInOptions: vi.fn(), signIn: vi.fn(), leave: vi.fn(), policy: vi.fn(), resources: vi.fn(), installResource: vi.fn(),
}));
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)), api: native }));
vi.mock('./native', () => ({ native }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

import { ApprovalSegmented } from '../components/ApprovalSegmented';
import { PermissionSelector } from '../components/PermissionSelector';
import { SettingsNavigation } from '../components/SettingsNavigation';
import { managedStatus } from './fixtures';
import ManagedBadge from './ManagedBadge';
import ManagedHost from './ManagedHost';
import { ManagedNotice, pageLocks } from './ManagedNotice';
import OrganizationSettings from './settings';
import ShareDialog from './ShareDialog';
import { accessLock, refreshEnterprise, type EnterpriseStatus } from './status';

const use = async (status: EnterpriseStatus) => {
  native.enterpriseStatus.mockResolvedValue(status);
  await act(async () => { await refreshEnterprise(); });
};
const events = new Map<string, (payload: unknown) => void>();
const me = { user: { id: 'u1', email: 'ada@acme.test', name: 'Ada' }, organization: { id: 'org', name: 'Acme', slug: 'acme' }, roles: ['developer'], permissions: ['sharing.create'], scoped: [], teams: [], client: 'desktop', unreadNotifications: 0 };

beforeEach(async () => {
  vi.clearAllMocks();
  events.clear();
  native.on.mockImplementation(async (event: string, handler: (payload: unknown) => void) => { events.set(event, handler); return () => events.delete(event); });
  native.answer.mockResolvedValue(undefined);
  native.request.mockImplementation(async (_method: string, path: string) => ({ ok: path === '/v1/me' ? me : path.startsWith('/v1/directory') ? [{ id: 'u2', email: 'bob@acme.test', name: 'Bob' }] : [] }));
  await use({ managed: false });
});

describe('personal use', () => {
  it('shows no lock, badge or extra page', async () => {
    const { container } = render(<><ManagedBadge onOpen={vi.fn()} /><ManagedNotice page="security" /></>);
    expect(container).toBeEmptyDOMElement();
    render(<><SettingsNavigation page="general" onPage={vi.fn()} />
      <ApprovalSegmented value="ask" onChange={vi.fn()} name="mode" labelledBy="x" />
      <PermissionSelector accessMode="ask" onAccessModeChange={vi.fn()} /></>);
    expect(screen.getByRole('button', { name: 'Settings: Organization' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Settings: Managed policies' })).toBeNull();
    await userEvent.type(screen.getByRole('searchbox'), 'enterprise');
    expect(screen.getAllByRole('button', { name: /^Settings: / })).toHaveLength(1);
    for (const mode of ['Ask for approval', 'Auto-approve reads', 'Full access']) expect(screen.getByRole('radio', { name: mode })).toBeEnabled();
    expect(accessLock(null, 'fullAccess')).toBeNull();
    expect(native.request).not.toHaveBeenCalled();
    expect(native.on).not.toHaveBeenCalled();
  });

  it('stays personal when the state cannot be read', async () => {
    native.enterpriseStatus.mockRejectedValue(new Error('offline'));
    expect(await refreshEnterprise()).toEqual({ managed: false });
  });

  it('joins with a code only after the organization was found', async () => {
    const user = userEvent.setup();
    native.signInOptions.mockResolvedValue({ organization: { id: 'org', name: 'Acme', slug: 'acme' }, connections: [], codes: true });
    native.signIn.mockRejectedValueOnce(new Error('This code is not valid.')).mockImplementation(async () => { native.enterpriseStatus.mockResolvedValue(managedStatus()); });
    render(<OrganizationSettings page="organization" navigate={vi.fn()} onStartInChat={vi.fn()} />);
    expect(screen.queryByLabelText('Invitation code')).toBeNull();
    await user.type(screen.getByLabelText('Server address'), 'https://lmcode.acme.test');
    await user.type(screen.getByLabelText('Organization'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Invitation code'), 'synthetic-code');
    await user.click(screen.getByRole('button', { name: 'Join with code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This code is not valid.');
    await user.click(screen.getByRole('button', { name: 'Join with code' }));
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeVisible();
    expect(native.signIn).toHaveBeenLastCalledWith({ server: 'https://lmcode.acme.test', organization: 'acme', code: 'synthetic-code' });
  });
});

describe('managed use', () => {
  it('locks modes above the ceiling with an explanation', async () => {
    await use(managedStatus({ limits: { access: 'autoApproveReads', tools: { shell: { effect: 'deny', message: 'Shell is blocked.' } } } as never }));
    const change = vi.fn();
    render(<><ApprovalSegmented value="ask" onChange={change} name="mode" labelledBy="x" /><PermissionSelector accessMode="ask" onAccessModeChange={change} />
      <ManagedNotice page="bash" /><ManagedBadge onOpen={vi.fn()} /></>);
    expect(screen.getByRole('radio', { name: /Full access\. Managed by Acme/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Auto-approve reads' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /^Permission mode/ }));
    const full = within(screen.getByRole('group', { name: 'Permission options' })).getByRole('button', { name: /Full access\. Managed by Acme/ });
    expect(full).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(full);
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('note', { name: 'Managed by your organization' })).toHaveTextContent('Shell is blocked.');
    expect(screen.getByRole('button', { name: /^Acme: Managed/ })).toBeVisible();
  });

  it('lists every organization page and says when AI use is blocked', async () => {
    const blocked = managedStatus({ condition: { state: 'blocked', message: 'The policy signature is not valid.' } });
    await use(blocked);
    render(<><SettingsNavigation page="org-sync" onPage={vi.fn()} /><ManagedBadge onOpen={vi.fn()} /></>);
    for (const name of ['Organization', 'Members and teams', 'Managed policies', 'AI providers and models', 'Tool permissions', 'Devices', 'Policy synchronization', 'Security status', 'Shared resources']) {
      expect(screen.getByRole('button', { name: `Settings: ${name}` })).toBeVisible();
    }
    expect(screen.getByRole('button', { name: 'Settings: Policy synchronization' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /AI use is blocked/ })).toBeVisible();
    expect(pageLocks(blocked, 'bash')).toEqual(['The policy signature is not valid.']);
  });

  it('treats closing a question as no', async () => {
    await use(managedStatus());
    render(<ManagedHost onOpen={vi.fn()} />);
    await waitFor(() => expect(events.has('enterprise-prompt')).toBe(true));
    const ask = (id: string) => act(async () => events.get('enterprise-prompt')!({ id, title: 'Send sensitive content?', message: `Contains an email address (${id}).` }));
    await ask('a');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(native.answer).toHaveBeenLastCalledWith('a', false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await ask('b');
    await ask('c');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(native.answer).toHaveBeenLastCalledWith('b', true);
    expect(await screen.findByText(/\(c\)/)).toBeVisible();
    // The request ended by itself, so the question goes away without an answer.
    await act(async () => events.get('enterprise-prompt-closed')!({ id: 'c' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(native.answer).toHaveBeenCalledTimes(2);
  });

  it('shares only chosen messages and asks again before sending sensitive ones', async () => {
    const user = userEvent.setup();
    await use(managedStatus());
    const message = (id: string, role: string) => ({ id, conversationId: 'c', role, content: `${role} text`, reasoning: '', status: 'complete', createdAt: 1 });
    native.messages.mockResolvedValue([message('1', 'user'), message('2', 'tool'), message('3', 'assistant')]);
    native.share.mockResolvedValueOnce({ error: { message: 'This contains an email address.', confirm: true } }).mockResolvedValue({ ok: { id: 's' } });
    const shared = vi.fn();
    render(<ShareDialog conversationId="c" title="Plan" onClose={vi.fn()} onShared={shared} />);
    expect(await screen.findByRole('checkbox', { name: /Tool result/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Share' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    await user.click(await screen.findByRole('button', { name: 'Choose' }));
    await user.click(await screen.findByRole('button', { name: 'Share' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This contains an email address.');
    expect(shared).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Share anyway' }));
    await waitFor(() => expect(shared).toHaveBeenCalled());
    expect(native.share.mock.calls.map(([input]) => [input.messageIds, input.audience, input.confirmed])).toEqual([[['1', '3'], ['user:u2'], false], [['1', '3'], ['user:u2'], true]]);
  });

  it('shows the permissions of a resource before installing it', async () => {
    const user = userEvent.setup();
    await use(managedStatus({ signedIn: false }));
    native.resources.mockResolvedValue([{ id: 'r', kind: 'skill', name: 'Release notes', description: '', version: 2, content: { text: 'Write.' }, capabilities: ['shell'], mandatory: false, installedVersion: null }]);
    native.installResource.mockResolvedValue(undefined);
    render(<OrganizationSettings page="org-shared" navigate={vi.fn()} onStartInChat={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Install' }));
    expect(native.installResource).not.toHaveBeenCalled();
    expect(screen.getByText(/asks for: shell/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Allow and install' }));
    await waitFor(() => expect(native.installResource).toHaveBeenCalledWith('r', ['shell']));
  });

  it('names what leaving deletes', async () => {
    await use(managedStatus());
    render(<OrganizationSettings page="organization" navigate={vi.fn()} onStartInChat={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Leave organization' }));
    expect(screen.getByText(/2 threads that belong to the organization are deleted/)).toBeVisible();
    expect(native.leave).not.toHaveBeenCalled();
  });
});
