import { useMemo, useRef, useState } from 'react';
import type { SideChatContext } from '../components/SideChatPanel';

type Callbacks = { [K in keyof SideChatContext as NonNullable<SideChatContext[K]> extends (...args: never[]) => unknown ? K : never]: SideChatContext[K] };
type Values = Omit<SideChatContext, keyof Callbacks>;

/** What a side chat takes from the thread it sits beside. The context keeps its
 * identity until a value changes, so typing in the thread never re-renders it.
 * The callbacks stay the same for good and always run their latest version. */
export function useSideChatContext(values: Values, callbacks: Callbacks): SideChatContext {
  const latest = useRef(callbacks);
  latest.current = callbacks;
  const [stable] = useState(() => Object.fromEntries((Object.keys(callbacks) as (keyof Callbacks)[]).map(name =>
    [name, (...args: unknown[]) => (latest.current[name] as (...args: unknown[]) => unknown)(...args)])) as unknown as Callbacks);
  // The caller always passes the same keys, so the length of this list is fixed.
  return useMemo(() => ({ ...values, ...stable }) as SideChatContext, Object.values(values));
}
