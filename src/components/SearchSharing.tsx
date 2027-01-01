import { useEffect, useState } from 'react';
import { api, errorMessage, type RecallPreview, type RetrievalShares, type SharingProvider } from '../lib/api';
import { SettingsRow, SettingsSection } from '../settings/ui';
import { Switch } from './ui/Fields';
import { Select } from './ui/Select';
import './semantic-search.css';

const choices: { key: keyof RetrievalShares; label: string; about: string }[] = [
  { key: 'code', label: 'Code search', about: 'Adds a tool that finds code by meaning. Needs a local index.' },
  { key: 'facts', label: 'Ranked facts', about: 'Sends the facts that fit the message. Standard threads use saved facts only when this is on.' },
  { key: 'summaries', label: 'Thread summaries', about: 'Adds matching summaries you saved.' },
  { key: 'notes', label: 'Notes', about: 'Adds matching sections from connected folders.' },
];
const reasons: Record<string, string> = { pinned: 'Pinned', text: 'Text', meaning: 'Meaning', both: 'Text and meaning' };

export function SearchSharing({ root }: { root: string }) {
  const [providers, setProviders] = useState<SharingProvider[]>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<RecallPreview>();
  useEffect(() => {
    let active = true;
    api.retrievalSharing(root)
      .then(list => { if (active) setProviders(list); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [root]);
  const provider = providers?.find(item => item.id === selected) ?? providers?.[0];
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const change = (key: keyof RetrievalShares, on: boolean) => run(async () => {
    if (!provider) return;
    await api.retrievalConfigure(root, provider.id, { ...provider.shares, [key]: on });
    setPreview(undefined);
    setProviders(await api.retrievalSharing(root));
  });
  return <SettingsSection title="Share with a model" description="Local search stays on this device until you turn on sharing for a provider. Connected agents never receive it.">
      {providers && !provider && <p className="settings-foot">Connect an API provider first.</p>}
      {provider && <>
        <SettingsRow title="Provider" description={`${provider.local ? 'On this device' : 'Excerpts leave this device'} · ${provider.baseUrl}`}
          control={id => <Select id={id} label="Provider" value={provider.id} disabled={busy} options={(providers ?? []).map(item => ({ value: item.id, label: item.name }))} onChange={next => { setSelected(next); setPreview(undefined); }} />} />
        {choices.map(({ key, label, about }) => <SettingsRow key={key} title={label} description={about}
          control={id => <Switch id={id} label={label} checked={provider.shares[key]} disabled={busy} onChange={on => void change(key, on)} />} />)}
        <form className="preference-row memory-add-row" onSubmit={event => {
          event.preventDefault();
          const draft = String(new FormData(event.currentTarget).get('draft')).trim();
          if (draft) void run(async () => setPreview(await api.retrievalRecallPreview(root, provider.id, draft)));
        }}>
          <input name="draft" aria-label="Message to preview" placeholder="Type a message to see what would be added…" maxLength={2000} />
          <button className="secondary" disabled={busy}>Preview</button>
        </form>
        {preview && <div className="semantic-options" role="status">
          <p>{preview.items.length
            ? `${preview.items.length} of ${preview.considered} matches · about ${preview.tokens} tokens. A long thread leaves room for less.`
            : 'Nothing would be added to this message.'}
          {preview.omittedPins > 0 && ` ${preview.omittedPins} pinned facts do not fit.`}</p>
          {preview.items.map(item => <div className="semantic-hit" key={`${item.kind}-${item.id}`}>
            <strong>{item.kind === 'fact' ? 'Fact' : item.source}</strong>
            <span>{item.text}</span>
            <small>{reasons[item.reason] ?? item.reason} · {item.tokens} tokens</small>
          </div>)}
        </div>}
      </>}
      {error && <p className="settings-foot" role="alert" data-bad>{error}</p>}
  </SettingsSection>;
}
