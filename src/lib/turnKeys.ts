/** A message gets its database ID once its run has ended. The turn keeps the key
 * it was first shown under, so finishing does not rebuild everything in it. */
const keys = new Map<string, string>();

export function keepTurnKey(savedId: string, shownId: string) {
  keys.set(savedId, shownId);
}

export const turnKey = (id: string) => keys.get(id) ?? id;
