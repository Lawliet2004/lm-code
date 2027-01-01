import { useState } from 'react';
import { count, useCan, useLoad, useSession, when } from './api';
import { Badge, Confirm, DataTable, FormDialog, Load, PageHead, Panel, Hint, type Values } from './ui';

interface Provider {
  id: string; name: string; api: string; baseUrl: string; hasCredential: boolean; enabled: boolean; timeoutSeconds: number;
  maxRetries: number; health: string; healthCheckedAt: string | null; healthError: string | null; models: number;
}
interface Model {
  id: string; providerId: string; providerName: string; name: string; upstreamName: string; enabled: boolean;
  contextTokens: number | null; maxOutputTokens: number | null; fallbackId: string | null;
}
const HEALTH = { healthy: ['good', 'Healthy'], degraded: ['warn', 'Unstable'], down: ['bad', 'Not working'] } as const;
export function Health({ value }: { value: string }) {
  const [tone, label] = HEALTH[value as keyof typeof HEALTH] ?? ['plain', 'Not checked'];
  return <Badge tone={tone}>{label}</Badge>;
}

export function Providers() {
  const can = useCan();
  const { request } = useSession();
  const list = useLoad<Provider[]>('/v1/providers');
  const [edit, setEdit] = useState<Partial<Provider> | null>(null);
  const [remove, setRemove] = useState<Provider | null>(null);
  const [testing, setTesting] = useState('');
  const [result, setResult] = useState('');
  const manage = can('providers.manage');
  const test = async (row: Provider) => {
    setTesting(row.id);
    setResult('');
    try {
      const answer = await request<{ health: string; error: string | null; models: string[] | null }>('POST', `/v1/providers/${row.id}/test`);
      setResult(answer.error ? `${row.name}: ${answer.error}` : `${row.name} works. It offers ${answer.models?.length ?? 0} models.`);
    } catch (e) {
      setResult(e instanceof Error ? e.message : String(e));
    }
    setTesting('');
    list.reload();
  };
  return (
    <>
      <PageHead title="AI providers" note="The gateway sends requests to these services. Their credentials stay on the server and never reach a device.">
        {manage && <button type="button" className="primary" onClick={() => setEdit({ api: 'openai', enabled: true, timeoutSeconds: 300, maxRetries: 1 })}>Add provider</button>}
      </PageHead>
      {result && <p role="status" className="ent-note">{result}</p>}
      <Panel>
        <Load from={list}>{rows => (
          <DataTable label="Providers" rows={rows} rowKey={row => row.id} empty="No provider yet. Policies decide which providers devices may use directly." columns={[
            { label: 'Provider', cell: row => <>{row.name}<small>{row.baseUrl}</small></>, sort: row => row.name },
            { label: 'Protocol', cell: row => row.api === 'anthropic' ? 'Claude' : 'OpenAI' },
            { label: 'Credential', cell: row => row.hasCredential ? 'Stored' : 'None' },
            { label: 'State', cell: row => row.enabled ? <><Health value={row.health} />{row.healthError ? <small>{row.healthError}</small> : row.healthCheckedAt && <small>{when(row.healthCheckedAt)}</small>}</> : <Badge>Disabled</Badge> },
            { label: 'Models', cell: row => count(row.models), sort: row => row.models, numeric: true },
            { label: '', cell: row => manage && <span className="ent-actions">
              <button type="button" className="secondary" disabled={!!testing} onClick={() => void test(row)}>{testing === row.id ? 'Testing…' : 'Test'}</button>
              <button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button>
              <button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button>
            </span> },
          ]} />
        )}</Load>
      </Panel>
      {edit && (
        <FormDialog title={edit.id ? 'Edit provider' : 'Add provider'} onClose={() => setEdit(null)}
          fields={[
            { name: 'name', label: 'Name', required: true },
            { name: 'api', label: 'Protocol', type: 'select', options: [{ value: 'openai', label: 'OpenAI-compatible' }, { value: 'anthropic', label: 'Claude-compatible' }] },
            { name: 'baseUrl', label: 'Address', required: true, help: 'For example https://api.openai.com/v1' },
            { name: 'credential', label: edit.hasCredential ? 'New API key' : 'API key', type: 'password', help: edit.hasCredential ? 'Leave empty to keep the stored key.' : undefined },
            { name: 'removeCredential', label: 'Remove the stored key', type: 'check', show: () => !!edit.hasCredential },
            { name: 'timeoutSeconds', label: 'Time limit in seconds', type: 'number', min: 5, max: 3600, required: true },
            { name: 'maxRetries', label: 'Retries', type: 'number', min: 0, max: 5, required: true, help: 'Only before an answer started, and always at the same provider.' },
            { name: 'enabled', label: 'Enabled', type: 'check' },
          ]}
          initial={edit as Values}
          onSubmit={async values => {
            const body = { ...values, credential: values.credential || null, removeCredential: !!values.removeCredential };
            await request(edit.id ? 'PUT' : 'POST', edit.id ? `/v1/providers/${edit.id}` : '/v1/providers', body);
            list.reload();
          }} />
      )}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Its stored credential and its models are deleted. Requests to those models fail."
        onConfirm={async () => { await request('DELETE', `/v1/providers/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
    </>
  );
}

export function Models() {
  const can = useCan();
  const { request } = useSession();
  const list = useLoad<Model[]>('/v1/models');
  const providers = useLoad<Provider[]>('/v1/providers');
  const [edit, setEdit] = useState<Partial<Model> | null>(null);
  const [remove, setRemove] = useState<Model | null>(null);
  const manage = can('providers.manage');
  const all = list.data ?? [];
  return (
    <>
      <PageHead title="Models" note="Names that clients of the gateway use. A policy can allow different models for each team.">
        {manage && <button type="button" className="primary" disabled={!providers.data?.length} onClick={() => setEdit({ enabled: true })}>Add model</button>}
      </PageHead>
      {providers.data?.length === 0 && <Hint>Add a provider first. Its models can be offered here.</Hint>}
      <Panel>
        <Load from={list}>{rows => (
          <DataTable label="Models" rows={rows} rowKey={row => row.id} search={row => row.name + row.providerName} empty="No model yet." columns={[
            { label: 'Model', cell: row => <>{row.name}{row.upstreamName !== row.name && <small>{row.upstreamName}</small>}</>, sort: row => row.name },
            { label: 'Provider', cell: row => row.providerName, sort: row => row.providerName },
            { label: 'Context tokens', cell: row => row.contextTokens?.toLocaleString() ?? 'Not set', sort: row => row.contextTokens, numeric: true },
            { label: 'Output tokens', cell: row => row.maxOutputTokens?.toLocaleString() ?? 'Not set', sort: row => row.maxOutputTokens, numeric: true },
            { label: 'Fallback', cell: row => rows.find(item => item.id === row.fallbackId)?.name ?? 'None' },
            { label: 'State', cell: row => row.enabled ? <Badge tone="good">Enabled</Badge> : <Badge>Disabled</Badge> },
            { label: '', cell: row => manage && <span className="ent-actions">
              <button type="button" className="secondary" onClick={() => setEdit(row)}>Edit</button>
              <button type="button" className="secondary" onClick={() => setRemove(row)}>Delete</button>
            </span> },
          ]} />
        )}</Load>
      </Panel>
      {edit && (
        <FormDialog title={edit.id ? 'Edit model' : 'Add model'} onClose={() => setEdit(null)}
          fields={[
            { name: 'providerId', label: 'Provider', type: 'select', options: (providers.data ?? []).map(item => ({ value: item.id, label: item.name })) },
            { name: 'name', label: 'Name for clients', required: true },
            { name: 'upstreamName', label: 'Name at the provider', help: 'Leave empty if it is the same.' },
            { name: 'contextTokens', label: 'Context tokens', type: 'number', min: 1 },
            { name: 'maxOutputTokens', label: 'Output tokens', type: 'number', min: 1 },
            { name: 'fallbackId', label: 'Fallback model', type: 'select', help: 'Used only when this model fails and the policy allows a fallback.', options: [{ value: '', label: 'None' }, ...all.filter(item => item.id !== edit.id).map(item => ({ value: item.id, label: `${item.name} (${item.providerName})` }))] },
            { name: 'enabled', label: 'Enabled', type: 'check' },
          ]}
          initial={{ ...edit, fallbackId: edit.fallbackId ?? '' } as Values}
          onSubmit={async values => {
            const body = { ...values, upstreamName: values.upstreamName || null, contextTokens: values.contextTokens || null, maxOutputTokens: values.maxOutputTokens || null, fallbackId: values.fallbackId || null };
            await request(edit.id ? 'PUT' : 'POST', edit.id ? `/v1/models/${edit.id}` : '/v1/models', body);
            list.reload();
          }} />
      )}
      {remove && <Confirm title={`Delete ${remove.name}?`} action="Delete" text="Requests that name this model fail."
        onConfirm={async () => { await request('DELETE', `/v1/models/${remove.id}`); list.reload(); }} onClose={() => setRemove(null)} />}
    </>
  );
}
