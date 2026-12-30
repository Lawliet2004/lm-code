/** Runs `task` for every item with at most `limit` running at a time. */
export async function withLimit<T>(items: readonly T[], limit: number, task: (item: T) => Promise<void>) {
  const waiting = [...items];
  const worker = async () => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
