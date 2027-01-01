import type { GitHubListItem } from './types';

type Layer = Pick<GitHubListItem, 'number' | 'headRefName' | 'baseRefName' | 'isCrossRepository'>;
const same = (one: Layer, other: Layer) => one.number === other.number;

/** The open pull request whose branch this one goes into. A branch of a fork may have the same name and is not meant. */
export const below = <T extends Layer>(items: readonly T[], item: Layer): T | undefined =>
  item.baseRefName ? items.find(other => !same(other, item) && !other.isCrossRepository && other.headRefName === item.baseRefName) : undefined;
/** The open pull requests that go into the branch of this one. */
export const above = <T extends Layer>(items: readonly T[], item: Layer): T[] =>
  item.isCrossRepository || !item.headRefName ? [] : items.filter(other => !same(other, item) && other.baseRefName === item.headRefName);

/** Every pull request of the stack, the lowest first, with how far up it is. Empty when it stands alone. */
export function stackOf<T extends Layer>(items: readonly T[], item: T): { item: T; level: number }[] {
  const path = [item];
  for (let next = below(items, item); next && !path.some(seen => same(seen, next!)); next = below(items, next)) path.unshift(next);
  const layers: { item: T; level: number }[] = [];
  const climb = (layer: T, level: number) => {
    if (layers.some(seen => same(seen.item, layer))) return;
    layers.push({ item: layer, level });
    above(items, layer).forEach(next => climb(next, level + 1));
  };
  climb(path[0], 0);
  return layers.length > 1 ? layers : [];
}
