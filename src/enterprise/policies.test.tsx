import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SessionContext, query, money, type Me, type Request } from './api';
import { DayChart } from './charts';
import { EffectiveSettings } from './Policies';
import { PolicyEditor } from './PolicyEditor';
import { SECTIONS, read, settingLabel, write } from './policyFields';
import { DataTable } from './ui';

const me = (permissions: string[]): Me => ({ user: { id: 'u', email: 'a@acme.test', name: 'A' }, organization: { id: 'o', name: 'Acme', slug: 'acme' }, roles: [], permissions, scoped: [], teams: [], client: 'console', unreadNotifications: 0 });
const document = { schema: 'lmcode.policy/1', tools: { categories: { shell: 'ask' } } };
const version = { version: 3, note: 'Start', authorEmail: 'a@acme.test', createdAt: '2026-01-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z', publishedByEmail: 'b@acme.test', restoredFrom: null, document };
const policy = { id: 'p', name: 'Base', description: '', publishedVersion: 3, latestVersion: 3, archivedAt: null, updatedAt: null, assignments: [{ scope: 'organization', scopeId: null }] };

function editor(permissions: string[], review: unknown = { valid: true, problems: [], conflicts: [], changes: [{ setting: 'tools.categories.shell', before: 'ask', after: 'deny' }] }) {
  const request = vi.fn(async (_method: string, path: string, _body?: unknown): Promise<unknown> => (path === '/v1/policies/p' ? { policy, versions: [version] } : path === '/v1/policy/validate' ? review : {}));
  render(<SessionContext.Provider value={{ request: request as unknown as Request, me: me(permissions) }}><PolicyEditor id="p" onBack={vi.fn()} /></SessionContext.Provider>);
  return request;
}

describe('policy documents', () => {
  it('sets and removes one setting without touching the others', () => {
    const next = write(document, 'tools.maxAccessMode', 'ask');
    expect(next).toEqual({ schema: 'lmcode.policy/1', tools: { categories: { shell: 'ask' }, maxAccessMode: 'ask' } });
    expect(document.tools).toEqual({ categories: { shell: 'ask' } });
    expect(write(document, 'tools.categories.shell', undefined)).toEqual({ schema: 'lmcode.policy/1' });
    expect(read(next, 'tools.maxAccessMode')).toBe('ask');
    expect(settingLabel('tools.categories.shell')).toBe('Tools: Shell commands');
  });

  it('keeps an empty approval list, because it allows nothing', () => {
    const empty = write({}, 'models.allowed', []);
    expect(empty).toEqual({ models: { allowed: [] } });
    render(<EffectiveSettings documents={[{ name: 'Base', document: empty }]} />);
    expect(screen.getByText('Nothing allowed')).toBeVisible();
  });

  it('gives every setting its own path', () => {
    const paths = SECTIONS.flatMap(section => section.settings.map(setting => setting.path));
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe('PolicyEditor', () => {
  it('validates, compares and saves the edited document', async () => {
    const user = userEvent.setup();
    const request = editor(['policies.read', 'policies.write', 'policies.publish']);
    await user.click(await screen.findByRole('tab', { name: 'Tool permissions' }));
    const save = screen.getByRole('button', { name: 'Save version' });
    expect(save).toBeDisabled();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Shell commands' }), 'deny');
    await waitFor(() => expect(save).toBeEnabled());
    const changes = screen.getByRole('region', { name: 'Changes' });
    expect(within(changes).getByText('Tools: Shell commands')).toBeVisible();
    await user.click(save);
    await user.type(screen.getByLabelText('What changed?'), 'Block shell');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('POST', '/v1/policies/p/versions', { document: { schema: 'lmcode.policy/1', tools: { categories: { shell: 'deny' } } }, note: 'Block shell', basedOn: 3 }));
  });

  it('does not offer to save a document the server refuses', async () => {
    const user = userEvent.setup();
    editor(['policies.read', 'policies.write'], { valid: false, problems: [{ setting: 'tools.shel', message: 'Unknown setting.' }] });
    await user.click(await screen.findByRole('tab', { name: 'Tool permissions' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Shell commands' }), 'deny');
    expect(await screen.findByText(/Unknown setting/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save version' })).toBeDisabled();
  });

  it('is read only without the permission to write', async () => {
    editor(['policies.read']);
    expect(await screen.findByRole('heading', { name: 'Base' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save version' })).toBeNull();
    expect(screen.getByRole('group', { name: 'AI providers and models' })).toBeDisabled();
  });
});

describe('shared parts', () => {
  it('sorts, searches and pages a table with unknown values last', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 30 }, (_, index) => ({ name: `Row ${index}`, value: index === 5 ? null : index }));
    render(<DataTable label="Rows" rows={rows} rowKey={row => row.name} search={row => row.name} empty="None" columns={[
      { label: 'Name', cell: row => row.name }, { label: 'Value', cell: row => row.value ?? 'Unknown', sort: row => row.value, numeric: true },
    ]} />);
    const cells = () => screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[1].textContent);
    await user.click(screen.getByRole('button', { name: 'Value' }));
    expect(cells().slice(0, 2)).toEqual(['29', '28']);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(cells().pop()).toBe('Unknown');
    await user.type(screen.getByRole('searchbox'), 'Row 12');
    expect(cells()).toEqual(['12']);
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('Nothing matches your search.')).toBeVisible();
  });

  it('offers every chart value as a table', async () => {
    render(<DayChart title="Cost" dates={['2026-01-01', '2026-01-02']} series={[{ name: 'Cost', value: index => index * 2_000_000 }]} format={money} empty="No cost" />);
    await userEvent.click(screen.getByRole('button', { name: 'Show table' }));
    expect(within(screen.getByRole('region', { name: 'Cost' })).getByText('$2.00')).toBeVisible();
  });

  it('never shows an unknown amount as zero', () => {
    expect([money(null), money(0), money(500)]).toEqual(['Unknown', '$0.00', '< $0.01']);
    expect(query({ a: '', b: null, c: 'x y', d: 0 })).toBe('?c=x+y&d=0');
  });
});
