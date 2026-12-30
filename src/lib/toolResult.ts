import type { ToolWords } from './toolWords';

type Data = Record<string, unknown>;
const listed = (data: Data, ...keys: string[]) => {
  const lists = keys.map(key => data[key]).filter(Array.isArray) as unknown[][];
  return lists.find(entries => entries.length) ?? lists[0];
};
const count = (amount: number, one: string, many = `${one}s`) => `${amount.toLocaleString()} ${amount === 1 ? one : many}`;

/** What a search or listing returned. Backends record it under several names,
 * and leave the ones that do not apply empty. */
export function resultEntries(data: Data): unknown[] | undefined {
  return listed(data, 'matches', 'results', 'entries', 'hits');
}

/** The few words at the end of a finished row: how much it found. `links` are the
 * distinct web pages the reader can open, which is fewer than a search returns. */
export function resultAmount(name: string, words: ToolWords, data: Data | null, args: Data = {}, links?: number): string | undefined {
  if (!data) return;
  const native = name.replace(/^workspace_/, '');
  if (native === 'memory_recall') { const facts = listed(data, 'facts'); return facts && (facts.length ? count(facts.length, 'fact') : 'nothing saved yet'); }
  if (native === 'taste_recall') { const notes = listed(data, 'notes'); return notes?.length ? count(notes.length, 'note') : undefined; }
  if (native === 'git_status') { const files = listed(data, 'files'); return files && (files.length ? count(files.length, 'change') : 'no changes'); }
  if (native === 'check_report' || native === 'check_run') return checkAmount(data.report as Data | undefined);
  if (!['search', 'folder', 'web'].includes(words.kind)) return;
  const entries = words.kind === 'web' && (links || data.sources) ? links : resultEntries(data)?.length;
  const total = [args.resultCount, args.totalResults, data.totalResults].find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  const partial = Boolean(data.hasMore || data.incomplete || data.truncated);
  const amount = partial ? entries : entries || total !== undefined ? total ?? entries : entries;
  if (amount === undefined) return;
  if (!amount) return words.kind === 'folder' ? 'empty' : 'no results';
  return `${count(amount, words.kind === 'folder' ? 'item' : 'result')}${partial ? ' shown' : ''}`;
}

function checkAmount(report: Data | undefined): string | undefined {
  const tests = (report?.tests ?? report?.counts ?? report?.summary ?? report) as Data | undefined;
  const parts = (['failed', 'passed'] as const).flatMap(key => typeof tests?.[key] === 'number' && (tests[key] || key === 'passed') ? [`${(tests[key] as number).toLocaleString()} ${key}`] : []);
  return parts.length ? parts.join(', ') : undefined;
}
