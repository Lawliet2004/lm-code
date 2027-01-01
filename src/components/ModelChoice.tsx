import { useMemo } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import type { ProjectDefaultModel } from '../lib/projectSettings';
import { EFFORT_LABELS, formatCompactModelName, formatDriverLabel, listBuiltInDefaultModelOptions, resolveApiProviderBrand, resolveDefaultProviderSummary } from '../lib/providerHub';
import type { ModelSelection, ProviderConnection } from '../lib/types';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { Select, type SelectOption } from './ui/Select';

const DEFAULT = '';
const keyOf = (model: Pick<ProjectDefaultModel, 'instanceId' | 'providerId' | 'modelId'>) => JSON.stringify([model.instanceId, model.providerId ?? null, model.modelId ?? '']);
export const effortName = (effort: string) => EFFORT_LABELS[effort] ?? effort;

interface Entry { model: ProjectDefaultModel; name: string; group: string; driver: string; efforts: string[]; effort: string }
export interface ModelSources { hub?: ProviderHub; providers?: ProviderConnection[]; preferredModel?: ModelSelection }

/** Every model a thread can use: connected agents by account, then API models by provider. */
export function useModels({ hub, providers, preferredModel }: ModelSources, only?: 'api') {
  const config = hub?.snapshot?.config, statuses = hub?.snapshot?.statuses;
  return useMemo(() => {
    const entries: Entry[] = [];
    if (only !== 'api') for (const instance of config?.instances ?? []) {
      const status = statuses?.find(item => item.instanceId === instance.id);
      const models = (status?.models ?? []).filter(model => !model.hidden && !model.isCustom);
      if (!instance.enabled || !(status?.connected || models.length)) continue;
      const group = instance.displayName.trim() || status?.displayName?.trim() || formatDriverLabel(instance.driver);
      for (const model of models) entries.push({
        model: { instanceId: instance.id, modelId: model.id, label: model.name, driver: instance.driver },
        name: formatCompactModelName(model.name || model.id), group, driver: instance.driver,
        efforts: model.supportedEfforts ?? [], effort: instance.reasoningEffort || model.defaultEffort || '',
      });
      if (!models.length) entries.push({ model: { instanceId: instance.id, label: group, driver: instance.driver }, name: 'Its default model', group, driver: instance.driver, efforts: [], effort: instance.reasoningEffort });
    }
    for (const option of listBuiltInDefaultModelOptions(providers, preferredModel)) {
      const provider = providers?.find(item => item.id === option.selection.providerId);
      entries.push({
        model: { instanceId: 'lmcode', providerId: option.selection.providerId, modelId: option.selection.modelId, label: option.selection.modelId, driver: 'lmcode' },
        name: formatCompactModelName(option.selection.modelId || option.label), group: provider ? `${provider.name} · API` : 'API', driver: resolveApiProviderBrand(provider), efforts: [], effort: '',
      });
    }
    const usual = resolveDefaultProviderSummary({ config, statuses, providers, preferredModel });
    return {
      entries,
      usual: { name: `${formatCompactModelName(usual.modelLabel)}`, model: { instanceId: usual.instanceId, modelId: usual.modelId, label: usual.modelLabel, ...(usual.isBuiltIn && { providerId: preferredModel?.providerId ?? null }) } as ProjectDefaultModel },
      find: (model: ProjectDefaultModel) => entries.find(entry => keyOf(entry.model) === keyOf(model)) ?? entries.find(entry => entry.model.instanceId === model.instanceId && (!model.modelId || entry.model.modelId === model.modelId)),
    };
  }, [config, statuses, providers, preferredModel, only]);
}

/** Picks a model for settings. `null` stands for the default. */
export function ModelChoice({ id, label, value, onChange, models, defaultLabel, defaultHint, disabled }: {
  id?: string; label: string; value: ProjectDefaultModel | null; onChange: (model: ProjectDefaultModel | null) => void;
  models: ReturnType<typeof useModels>; defaultLabel?: string; defaultHint?: string; disabled?: boolean;
}) {
  const chosen = value ? models.find(value) : undefined;
  const options = useMemo((): SelectOption[] => [
    ...(defaultLabel ? [{ value: DEFAULT, label: defaultLabel, hint: defaultHint }] : []),
    // A model that is gone still shows what was picked.
    ...(value && !chosen ? [{ value: keyOf(value), label: value.label || value.modelId || value.instanceId, hint: 'Not available now', group: 'Chosen before' }] : []),
    ...models.entries.map(entry => ({ value: keyOf(entry.model), label: entry.name, group: entry.group, icon: <ProviderIcon driver={entry.driver} size={14} /> })),
  ], [models, value, chosen, defaultLabel, defaultHint]);
  return <Select id={id} label={label} value={value ? keyOf(chosen?.model ?? value) : DEFAULT} options={options} disabled={disabled} searchable={options.length > 8}
    placeholder="Choose a model" empty="Connect an agent or an API provider first"
    onChange={key => onChange(key === DEFAULT ? null : models.entries.find(entry => keyOf(entry.model) === key)?.model ?? null)} />;
}
