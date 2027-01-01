import { useMemo } from 'react';
import { Plus, X } from 'lucide-react';
import { MAX_ALSO, sameModel, setAlsoModels, useAlsoModels } from '../lib/alsoModels';
import { getPlace, setPlace } from '../lib/newThreadPlace';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { useModels, type ModelSources } from './ModelChoice';
import { Select, type SelectOption } from './ui/Select';
import './AlsoModels.css';

/** Sends the first message to more models, so their answers can be compared. */
export function AlsoModels({ placeKey, sources, disabled }: { placeKey: string; sources: ModelSources; disabled?: boolean }) {
  const models = useModels(sources);
  const chosen = useAlsoModels();
  const options = useMemo((): SelectOption[] => models.entries.flatMap((entry, index) => (chosen.some(model => sameModel(model, entry.model)) ? [] : [{
    value: String(index), label: entry.name, group: entry.group, icon: <ProviderIcon driver={entry.driver} size={14} />,
  }])), [models, chosen]);
  // With a single model there is nothing to compare.
  if (models.entries.length < 2 && !chosen.length) return null;

  function add(index: string) {
    setAlsoModels([...chosen, models.entries[Number(index)].model]);
    // They must not change the same files. The person can still choose otherwise for the first one.
    const place = getPlace(placeKey);
    if (!place?.mode) setPlace(placeKey, { ...place, mode: 'worktree' });
  }
  return <span className="also-models">
    {chosen.map(model => {
      const entry = models.find(model);
      const name = entry?.name ?? model.label ?? model.modelId ?? model.instanceId;
      return <span key={JSON.stringify([model.instanceId, model.providerId, model.modelId])} className="also-model" title={`Also sent to ${name}, in a worktree of its own`}>
        <ProviderIcon driver={entry?.driver ?? model.driver ?? model.instanceId} size={13} /><span>{name}</span>
        <button type="button" aria-label={`Do not send to ${name}`} disabled={disabled} onClick={() => setAlsoModels(chosen.filter(item => item !== model))}><X size={12} /></button>
      </span>;
    })}
    {chosen.length < MAX_ALSO && <span className="also-add" title="Send this message to another model too. Each works in a worktree of its own.">
      <Plus size={13} aria-hidden="true" />
      <Select label="Also send to" value="" options={options} disabled={disabled} searchable={options.length > 8} placeholder={chosen.length ? 'Another' : 'Add a model'} onChange={add} />
    </span>}
  </span>;
}
