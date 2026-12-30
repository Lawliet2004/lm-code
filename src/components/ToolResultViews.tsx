import { useState, type ReactNode } from 'react';
import { CodeBlock } from './CodeBlock';
import { splitNumberedText } from '../lib/numberedText';
import { registryLanguageFromPath as languageFromPath } from '../lib/fileRegistry';
import { useSidebarRouter } from '../lib/sidebarContext';

type Data = Record<string, unknown>;
const records = (value: unknown): Data[] => (Array.isArray(value) ? value : []).filter((entry): entry is Data => entry !== null && typeof entry === 'object');
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((entry): entry is string => typeof entry === 'string');

/** What memory held or gained, as sentences. */
function MemoryView({ tool, args, data }: { tool: string; args: Data; data: Data }) {
  if (tool === 'memory_teach' || tool === 'taste_teach') {
    const saved = [args.fact, args.note].find((value): value is string => typeof value === 'string');
    return saved ? <p className="memory-saved">{saved}</p> : null;
  }
  const facts = [
    ...records(data.facts).flatMap(entry => typeof entry.fact === 'string' ? [{ text: entry.fact, everywhere: entry.scope === 'global' }] : []),
    ...strings(data.notes).map(text => ({ text, everywhere: false })),
  ];
  if (!facts.length) return tool === 'memory_recall' ? <p className="memory-empty">Nothing is saved for this project yet.</p> : null;
  return <ul className="memory-facts" aria-label="Remembered facts">
    {facts.map((fact, index) => <li key={index}>{fact.text}{fact.everywhere && <small>All projects</small>}</li>)}
  </ul>;
}

/** Several files, each with its own numbers, one after another. */
function FilesView({ files }: { files: Data[] }) {
  return <div className="files-result">{files.map((file, index) => {
    const path = String(file.path ?? 'File');
    const symbols = strings(file.symbols);
    const source = splitNumberedText(typeof file.content === 'string' ? file.content : symbols.join('\n'));
    // An outline skips lines, so its numbers stay in the text.
    return <CodeBlock key={index} title={path} code={source.text} firstLine={source.firstLine} lineNumbers={source.firstLine !== undefined}
      language={languageFromPath(path)} ariaLabel={`Contents of ${path}`} />;
  })}</div>;
}

const GIT_STATES: Record<string, string> = { M: 'Changed', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', U: 'Conflict', '?': 'New' };
function GitStatusView({ files }: { files: Data[] }) {
  if (!files.length) return <p className="memory-empty">Nothing has changed since the last commit.</p>;
  return <EntryList label="Changed files" entries={files.map(file => ({ path: String(file.path ?? ''), text: GIT_STATES[String(file.status ?? '').trim().charAt(0)] ?? '' }))} />;
}

export interface Entry { path?: string; line?: number; text?: string }
const SHOWN = 8;

/** Results as places to go: a file, its line, and what is there. */
export function EntryList({ entries, label = 'Results' }: { entries: Entry[]; label?: string }) {
  const [all, setAll] = useState(false);
  const sidebar = useSidebarRouter();
  const shown = all ? entries : entries.slice(0, SHOWN);
  return <>
    <ul className="entry-list" aria-label={label}>
      {shown.map((entry, index) => {
        const place = entry.path && (entry.line === undefined ? entry.path : `${entry.path}:${entry.line}`);
        const text = entry.text && (entry.text.length > 240 ? `${entry.text.slice(0, 240)}…` : entry.text);
        return <li key={index}>
          {place && (sidebar ? <button type="button" onClick={() => sidebar.openFile(entry.path!, entry.line)} title={`Open ${place}`}>{place}</button> : <code>{place}</code>)}
          {text && <span>{text}</span>}
        </li>;
      })}
    </ul>
    {entries.length > SHOWN && <button type="button" className="entry-more" aria-expanded={all} onClick={() => setAll(value => !value)}>
      {all ? 'Show fewer' : `Show all ${entries.length}`}</button>}
  </>;
}

/** One entry of a search or a listing, whatever its backend calls the fields. */
export function readEntry(value: unknown): Entry | undefined {
  if (typeof value === 'string') {
    const place = /^([^\s:]+):(\d+)(?::\s?(.*))?$/.exec(value);
    return place ? { path: place[1], line: Number(place[2]), text: place[3] } : { text: value };
  }
  const entry = value && typeof value === 'object' ? value as Data : {};
  const path = [entry.path, entry.name].find((name): name is string => typeof name === 'string');
  const text = [entry.text, entry.preview, entry.symbol].find((name): name is string => typeof name === 'string')?.trim();
  return path || text ? { path, line: typeof entry.line === 'number' ? entry.line : undefined, text } : undefined;
}

/** The plain form of a finished result, for tools whose record says less than
 * the words in it. The record stays available below. */
export function plainResult(name: string, args: Data, data: Data | null): ReactNode {
  if (!data) return undefined;
  const tool = name.replace(/^workspace_/, '');
  if (/^(?:memory|taste)_(?:recall|teach)$/.test(tool)) return <MemoryView tool={tool} args={args} data={data} />;
  if (tool === 'git_status' && Array.isArray(data.files)) return <GitStatusView files={records(data.files)} />;
  if ((tool === 'read_files' || tool === 'outline') && records(data.files).length) return <FilesView files={records(data.files)} />;
  return undefined;
}
