import { useSyncExternalStore } from 'react';
import type { ProjectDefaultModel } from './projectSettings';

/** Models that get the first message of the next thread too, each in a thread of its own. */
export const MAX_ALSO = 5;
let chosen: readonly ProjectDefaultModel[] = [];
const listeners = new Set<() => void>();

export const sameModel = (a: ProjectDefaultModel, b: ProjectDefaultModel) =>
  a.instanceId === b.instanceId && (a.providerId ?? null) === (b.providerId ?? null) && (a.modelId ?? '') === (b.modelId ?? '');
export function setAlsoModels(next: readonly ProjectDefaultModel[]) {
  chosen = next.slice(0, MAX_ALSO);
  for (const listener of listeners) listener();
}
export const alsoModels = () => chosen;
export function useAlsoModels() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, alsoModels);
}
