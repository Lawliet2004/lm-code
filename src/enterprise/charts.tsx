import { useId, useState } from 'react';

export interface Series { name: string; value: (index: number) => number }

/** Bars per day, on one axis that starts at zero. Every value is also in the
 * table, so color and hover are never the only way to read it. */
export function DayChart({ title, dates, series, format, empty }: {
  title: string;
  dates: string[];
  series: Series[];
  format: (value: number) => string;
  empty: string;
}) {
  const id = useId();
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const totals = dates.map((_, index) => series.reduce((sum, item) => sum + item.value(index), 0));
  const top = Math.max(...totals, 0);
  const day = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return (
    <figure className="ent-chart" aria-labelledby={id}>
      <figcaption>
        <span id={id}>{title}</span>
        {series.length > 1 && (
          <span className="ent-legend">{series.map((item, index) => <span key={item.name}><i data-series={index + 1} />{item.name}</span>)}</span>
        )}
        <button type="button" className="ent-link" aria-pressed={table} onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>
      </figcaption>
      {table ? (
        <div className="ent-table-wrap ent-chart-table" tabIndex={0} role="region" aria-label={title}>
          <table className="ent-table">
            <thead><tr><th scope="col">Day</th>{series.map(item => <th key={item.name} scope="col" data-numeric>{item.name}</th>)}</tr></thead>
            <tbody>{dates.map((date, index) => <tr key={date}><td>{day(date)}</td>{series.map(item => <td key={item.name} data-numeric>{format(item.value(index))}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : top === 0 ? <p className="ent-empty">{empty}</p> : (
        <div className="ent-plot" onMouseLeave={() => setAt(null)}>
          <span className="ent-axis-top">{format(top)}</span>
          <div className="ent-bars" role="img" aria-label={`${title}. Highest day: ${format(top)}. Use the table for every value.`}>
            {dates.map((date, index) => (
              <div key={date} data-active={at === index || undefined} onMouseEnter={() => setAt(index)}>
                {series.map((item, slot) => {
                  const value = item.value(index);
                  return value > 0 ? <span key={item.name} data-series={slot + 1} style={{ height: `${(value / top) * 100}%` }} /> : null;
                })}
              </div>
            ))}
          </div>
          <div className="ent-axis"><span>{day(dates[0])}</span><span>{day(dates[dates.length - 1])}</span></div>
          {at !== null && (
            <div className="ent-tooltip" data-side={at > dates.length / 2 ? 'left' : 'right'} style={{ '--at': (at + 0.5) / dates.length } as React.CSSProperties}>
              <span>{day(dates[at])}</span>
              {series.map((item, slot) => <div key={item.name}>{series.length > 1 && <i data-series={slot + 1} />}<b>{format(item.value(at))}</b><span>{item.name}</span></div>)}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}

/** Ranked bars with the value beside each one. */
export function Ranking({ label, rows, format, empty }: { label: string; rows: { name: string; value: number }[]; format: (value: number) => string; empty: string }) {
  const top = Math.max(...rows.map(row => row.value), 0);
  if (!top) return <p className="ent-empty">{empty}</p>;
  return (
    <ul className="ent-ranking" aria-label={label}>
      {rows.map(row => (
        <li key={row.name}>
          <span>{row.name}</span><b>{format(row.value)}</b>
          <i style={{ width: `${(row.value / top) * 100}%` }} />
        </li>
      ))}
    </ul>
  );
}

/** Progress toward a limit. The state is written out, not only colored. */
export function Meter({ label, value, limit, held = 0 }: { label: string; value: number; limit: number; held?: number }) {
  const share = limit > 0 ? (value + held) / limit : 1;
  const tone = share >= 1 ? 'bad' : share >= 0.8 ? 'warn' : 'good';
  return (
    <div className="ent-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(share * 100))}>
      <i data-tone={tone} style={{ width: `${Math.min(100, share * 100)}%` }} />
    </div>
  );
}
