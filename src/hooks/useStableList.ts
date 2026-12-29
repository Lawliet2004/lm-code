import { useLayoutEffect, useRef } from 'react';

/** Reuse the previous array while its entries are unchanged. A streamed token
 * replaces the message list but not the tool rows in it, so work derived from
 * those rows can keep its memoized result. */
export function useStableList<T>(next: T[]): T[] {
  const prior = useRef(next);
  const stable = sameList(prior.current, next) ? prior.current : next;
  useLayoutEffect(() => { prior.current = stable; });
  return stable;
}

export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((entry, index) => entry === b[index]));
}
