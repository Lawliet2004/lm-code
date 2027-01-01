import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { message, type Loaded } from './api';
import './enterprise.css';
import { OptionSelect } from '../components/ui/OptionSelect';

const Part = createContext(false);
/** Pages of their own that are shown as a part of another one. Their titles step back. */
export const Parts = ({ children }: { children: ReactNode }) => <Part.Provider value={true}>{children}</Part.Provider>;

export function PageHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  const part = useContext(Part);
  return (
    <header className="ent-head" data-part={part || undefined}>
      <div>{part ? <h2>{title}</h2> : <h1>{title}</h1>}{note && <p>{note}</p>}</div>
      {children && <div className="ent-actions">{children}</div>}
    </header>
  );
}

export function Panel({ title, note, action, children }: { title?: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  if (!title) return <section className="ent-panel">{children}</section>;
  return (
    <section className="ent-section" aria-labelledby={id}>
      <div className="ent-panel-head">
        <div><h2 id={id}>{title}</h2>{note && <p>{note}</p>}</div>
        {action && <div className="ent-actions">{action}</div>}
      </div>
      <div className="ent-panel">{children}</div>
    </section>
  );
}

/** Something to know that is not a problem. */
export const Hint = ({ children }: { children: ReactNode }) => <p className="ent-hint">{children}</p>;

/** Loading, error and content of one request. An error never hides data that
 * is already on the screen. */
export function Load<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  return (
    <>
      {from.error && <Problem text={from.error} retry={from.reload} />}
      {from.data !== undefined
        ? <div className="ent-load" aria-busy={from.loading}>{children(from.data)}</div>
        : !from.error && <p className="ent-empty" role="status">Loading…</p>}
    </>
  );
}

export function Problem({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className="ent-problem" role="alert">
      <span>{text}</span>
      {retry && <button type="button" className="secondary" onClick={retry}>Try again</button>}
    </div>
  );
}

export type Tone = 'good' | 'warn' | 'bad' | 'plain';
export function Badge({ tone = 'plain', children }: { tone?: Tone; children: ReactNode }) {
  return <span className="ent-badge" data-tone={tone}>{children}</span>;
}

export function Stat({ label, value, note, tone, onOpen }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone; onOpen?: () => void }) {
  const body = <><span className="ent-stat-label">{label}</span><strong>{value}</strong>{note && <span className="ent-stat-note" data-tone={tone}>{note}</span>}</>;
  return onOpen ? <button type="button" className="ent-stat" onClick={onOpen}>{body}</button> : <div className="ent-stat">{body}</div>;
}

export interface Column<T> {
  label: string;
  cell: (row: T) => ReactNode;
  /** Makes the column sortable. */
  sort?: (row: T) => string | number | null | undefined;
  numeric?: boolean;
}

const PAGE = 25;

/** Rows the server already limited, or a full list to page and filter here. */
export function DataTable<T>({ label, rows, columns, rowKey, empty, search, onOpen, paged = true }: {
  label: string;
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  empty: string;
  search?: (row: T) => string;
  onOpen?: (row: T) => void;
  paged?: boolean;
}) {
  const [text, setText] = useState('');
  const [sort, setSort] = useState<{ column: number; down: boolean } | null>(null);
  const [page, setPage] = useState(0);
  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const found = needle && search ? rows.filter(row => search(row).toLowerCase().includes(needle)) : [...rows];
    const by = sort && columns[sort.column]?.sort;
    if (by) {
      found.sort((a, b) => {
        const [x, y] = [by(a), by(b)];
        // Unknown values stay at the end in both directions.
        if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
        if (y === null || y === undefined) return -1;
        const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
        return sort.down ? -order : order;
      });
    }
    return found;
  }, [rows, text, sort, columns, search]);
  const pages = paged ? Math.max(1, Math.ceil(shown.length / PAGE)) : 1;
  const at = Math.min(page, pages - 1);
  const visible = paged ? shown.slice(at * PAGE, (at + 1) * PAGE) : shown;
  return (
    <>
      {search && rows.length > 0 && (
        <div className="ent-filters">
          <input type="search" aria-label={`Search ${label.toLowerCase()}`} placeholder="Search" value={text}
            onChange={event => { setText(event.target.value); setPage(0); }} />
        </div>
      )}
      {visible.length === 0 ? <p className="ent-empty">{rows.length ? 'Nothing matches your search.' : empty}</p> : (
        <div className="ent-table-wrap" tabIndex={0} role="region" aria-label={label}>
          <table className="ent-table">
            <thead><tr>
              {columns.map((column, index) => (
                <th key={column.label} scope="col" data-numeric={column.numeric}
                  aria-sort={sort?.column === index ? (sort.down ? 'descending' : 'ascending') : undefined}>
                  {column.sort ? (
                    <button type="button" onClick={() => setSort(old => ({ column: index, down: old?.column === index ? !old.down : !!column.numeric }))}>
                      {column.label}{sort?.column === index && (sort.down ? <ArrowDown size={12} aria-hidden /> : <ArrowUp size={12} aria-hidden />)}
                    </button>
                  ) : column.label || <span className="sr-only">Actions</span>}
                </th>
              ))}
            </tr></thead>
            <tbody>
              {visible.map(row => (
                <tr key={rowKey(row)}>
                  {columns.map((column, index) => (
                    <td key={column.label} data-numeric={column.numeric}>
                      {index === 0 && onOpen ? <button type="button" className="ent-link" onClick={() => onOpen(row)}>{column.cell(row)}</button> : column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && <Pager offset={at * PAGE} size={PAGE} total={shown.length} onOffset={offset => setPage(offset / PAGE)} />}
    </>
  );
}

export function Pager({ offset, size, total, onOffset }: { offset: number; size: number; total: number; onOffset: (offset: number) => void }) {
  if (total <= size) return null;
  return (
    <nav className="ent-pager" aria-label="Pages">
      <span>{offset + 1}–{Math.min(offset + size, total)} of {total.toLocaleString()}</span>
      <button type="button" className="secondary" disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - size))}>Previous</button>
      <button type="button" className="secondary" disabled={offset + size >= total} onClick={() => onOffset(offset + size)}>Next</button>
    </nav>
  );
}

export function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    const before = document.activeElement as HTMLElement | null;
    // The native dialog keeps the focus inside and the page behind inert.
    if (dialog?.showModal) dialog.showModal(); else dialog?.setAttribute('open', '');
    return () => before?.focus?.();
  }, []);
  return (
    <dialog ref={ref} className="ent-modal" data-wide={wide} aria-labelledby={id}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => event.stopPropagation()}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}

export type Value = string | number | boolean | string[] | null | undefined;
export type Values = Record<string, Value>;
export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'check' | 'list' | 'area' | 'password' | 'email' | 'many' | 'date';
  options?: { value: string; label: string }[];
  help?: string;
  required?: boolean;
  min?: number;
  max?: number;
  show?: (values: Values) => boolean;
}

export function Input({ field, value, onChange }: { field: Field; value: Value; onChange: (value: Value) => void }) {
  const id = useId();
  const help = field.help ? `${id}-help` : undefined;
  const shared = { id, 'aria-describedby': help, required: field.required };
  const text = value === null || value === undefined ? '' : String(value);
  if (field.type === 'check') {
    return (
      <div className="ent-field ent-check">
        <input {...shared} required={false} type="checkbox" checked={!!value} onChange={event => onChange(event.target.checked)} />
        <label htmlFor={id}>{field.label}</label>
        {field.help && <p id={help}>{field.help}</p>}
      </div>
    );
  }
  if (field.type === 'many') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className="ent-field" aria-describedby={help}>
        <legend>{field.label}</legend>
        {field.help && <p id={help}>{field.help}</p>}
        <div className="ent-options">
          {(field.options ?? []).map(option => (
            <label key={option.value}>
              <input type="checkbox" checked={chosen.includes(option.value)}
                onChange={event => onChange(event.target.checked ? [...chosen, option.value] : chosen.filter(item => item !== option.value))} />
              {option.label}
            </label>
          ))}
          {!field.options?.length && <span>There is nothing to choose yet.</span>}
        </div>
      </fieldset>
    );
  }
  return (
    <div className="ent-field">
      <label htmlFor={id}>{field.label}</label>
      {field.type === 'select' ? (
        <OptionSelect id={id} label={field.label} describedBy={help} value={text} onChange={onChange}>
          {(field.options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </OptionSelect>
      ) : field.type === 'area' ? (
        <textarea {...shared} rows={5} value={text} onChange={event => onChange(event.target.value)} />
      ) : field.type === 'list' ? (
        <ListInput {...shared} value={Array.isArray(value) ? value : []} onChange={onChange} />
      ) : (
        <input {...shared} type={field.type ?? 'text'} min={field.min} max={field.max} step={field.type === 'number' ? 'any' : undefined}
          autoComplete={field.type === 'password' ? 'new-password' : 'off'} value={text}
          onChange={event => onChange(field.type !== 'number' ? event.target.value : event.target.value === '' ? null : event.target.valueAsNumber)} />
      )}
      {field.help && <p id={help}>{field.help}</p>}
    </div>
  );
}

/** One entry per line. The text stays as typed until the field loses focus. */
function ListInput({ value, onChange, ...rest }: { value: string[]; onChange: (value: string[]) => void; id: string; required?: boolean }) {
  const [text, setText] = useState(value.join('\n'));
  const last = useRef(value.join('\n'));
  const outside = value.join('\n');
  if (outside !== last.current) { last.current = outside; setText(outside); }
  return (
    <textarea {...rest} rows={3} value={text} placeholder="One entry per line" onChange={event => {
      const lines = event.target.value.split('\n').map(line => line.trim()).filter(Boolean);
      last.current = lines.join('\n');
      setText(event.target.value);
      onChange(lines);
    }} />
  );
}

/** A form in a dialog. It stays open with the server's message on failure. */
export function FormDialog({ title, fields, initial = {}, submit = 'Save', note, onSubmit, onClose }: {
  title: string;
  fields: Field[];
  initial?: Values;
  submit?: string;
  note?: ReactNode;
  onSubmit: (values: Values) => Promise<unknown>;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Values>(() =>
    Object.fromEntries(fields.map(field => [field.name, initial[field.name] ?? (field.type === 'select' ? field.options?.[0]?.value : field.type === 'list' || field.type === 'many' ? [] : field.type === 'check' ? false : '')])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(values);
      onClose();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={send}>
        {note && <p className="ent-note">{note}</p>}
        {fields.filter(field => !field.show || field.show(values)).map(field => (
          <Input key={field.name} field={field} value={values[field.name]} onChange={value => setValues(old => ({ ...old, [field.name]: value }))} />
        ))}
        {error && <Problem text={error} />}
        <div className="ent-modal-actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Working…' : submit}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Ask before something that cannot be undone or affects other people. */
export function Confirm({ title, text, action, onConfirm, onClose }: { title: string; text: ReactNode; action: string; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <p className="ent-note">{text}</p>
      {error && <Problem text={error} />}
      <div className="ent-modal-actions">
        <button type="button" className="secondary" autoFocus onClick={onClose}>Cancel</button>
        <button type="button" className="primary ent-danger" disabled={busy} onClick={() => {
          setBusy(true);
          setError('');
          onConfirm().then(onClose, e => { setError(message(e)); setBusy(false); });
        }}>{busy ? 'Working…' : action}</button>
      </div>
    </Modal>
  );
}

/** A value the server shows only once. */
export function Secret({ title, note, value, onClose }: { title: string; note: string; value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="ent-note">{note}</p>
      <code className="ent-secret">{value}</code>
      <div className="ent-modal-actions">
        <button type="button" className="secondary" onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false))}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

export function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="ent-tabs" role="tablist" aria-label={label} onKeyDown={event => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = tabs[(tabs.findIndex(tab => tab.id === value) + step + tabs.length) % tabs.length];
      onChange(next.id);
      event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
    }}>
      {tabs.map(tab => (
        <button key={tab.id} type="button" role="tab" data-tab={tab.id} aria-selected={tab.id === value} tabIndex={tab.id === value ? 0 : -1} onClick={() => onChange(tab.id)}>{tab.label}</button>
      ))}
    </div>
  );
}

/** Save text the page already has as a file. */
export function download(name: string, text: string, type = 'application/json') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
