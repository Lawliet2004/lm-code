import { lazy, type ComponentProps, type ComponentType, type JSXElementConstructor } from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = JSXElementConstructor<any>;
type ComponentNames<M> = { [K in keyof M]: M[K] extends AnyComponent ? K : never }[keyof M];

/** Code that is fetched when it is needed, yet draws in the same frame once it
 * is here. React keeps a fallback up for 300 ms, so a plain `lazy` flashes one
 * even for a module that arrived long ago. */
export function onDemand<M extends object>(load: () => Promise<M>) {
  let module: M | undefined;
  let pending: Promise<M> | undefined;
  const fetch = () => pending ??= load().then(loaded => (module = loaded), error => {
    // The next attempt may succeed.
    pending = undefined;
    throw error;
  });
  return {
    preload() { void fetch().catch(() => {}); },
    component<K extends ComponentNames<M>>(name: K) {
      type Shown = ComponentType<ComponentProps<Extract<M[K], AnyComponent>>>;
      const pick = (loaded: M) => ({ default: loaded[name] as unknown as Shown });
      return lazy(() => {
        if (!module) return fetch().then(pick);
        const ready = pick(module);
        // React reads a loader that answers at once without suspending.
        return { then: (resolve: (value: typeof ready) => void) => resolve(ready) } as unknown as Promise<typeof ready>;
      });
    },
  };
}
