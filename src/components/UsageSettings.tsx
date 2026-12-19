import { useEffect, useState } from 'react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ProviderConnection } from '../lib/types';
import {
  categories,
  defaultRates,
  modelKey,
  summarize,
  type Prices,
  type UsageRow,
  type Totals,
} from '../lib/usage';
import './ActivitySettings.css';

const names = { input: 'Uncached input', cached: 'Cached input', output: 'Output', writes: 'Cache writes' };
const storageKey = 'lmcode-usage-v1';
interface Preferences {
  prices: Prices;
  tokens?: number;
  cost?: number;
}
function load(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (data?.prices && typeof data.prices === 'object') return data;
  } catch {
    /* Start with defaults if storage is inaccessible. */
  }
  return { prices: {} };
}
const count = (n: number) => n.toLocaleString();
const money = (n: number) =>
  n > 0 && n < 0.000001
    ? '<$0.000001'
    : n.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: Math.abs(n) < 1 ? 6 : 2,
      });
const cost = (t: Totals) =>
  t.missing && t.missing === t.tokens ? 'Unpriced' : money(t.cost) + (t.missing ? ' *' : '');
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format;
const providerId = (row: UsageRow) => row.provider ?? 'local';

function Switches<T extends string>({
  options,
  value,
  change,
}: {
  options: readonly T[];
  value: T;
  change: (next: T) => void;
}) {
  return (
    <div className="activity-switch">
      {options.map((option) => (
        <button key={option} aria-pressed={value === option} onClick={() => change(option)}>
          {option}
        </button>
      ))}
    </div>
  );
}

export function UsageSettings({ providers, hub }: { providers: ProviderConnection[]; hub: ProviderHub }) {
  const [prefs, setPrefs] = useState(load);
  const [saveError, setSaveError] = useState(false);
  const [rows, setRows] = useState<UsageRow[]>();
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [view, setView] = useState('Cost');
  const [range, setRange] = useState('7 days');
  const [group, setGroup] = useState('Model');
  const [editing, setEditing] = useState(false);
  function save(next: Preferences) {
    setPrefs(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }
  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    setError('');
    const start = new Date(now);
    start.setDate(start.getDate() - 89);
    start.setHours(0, 0, 0, 0);
    api
      .usageHistory(start.getTime())
      .then((data) => {
        if (active) setRows(data);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [now]);

  const statuses = hub.snapshot?.statuses ?? [];
  const providerName = (id: string) =>
    id === 'local'
      ? 'Local'
      : (providers.find((p) => p.id === id)?.name ??
        statuses.find((s) => s.instanceId === id)?.displayName ??
        id);
  const models = new Map(rows?.map((row) => [modelKey(row), row]));
  const modelName = (row: UsageRow) => row.model + ' · ' + providerName(providerId(row));
  const defaults = (row: UsageRow) =>
    defaultRates(
      row,
      providers.find((p) => p.id === row.provider)?.baseUrl,
      statuses.some((s) => s.instanceId === row.provider && s.driver === 'codex'),
    );
  const price = (row: UsageRow) => ({ ...defaults(row), ...prefs.prices[modelKey(row)] });
  const limits = view === 'Limits';
  const start = new Date(now);
  if (limits) start.setDate(1);
  else if (range === 'Past 24h') start.setTime(now - 86400000);
  else start.setDate(start.getDate() - parseInt(range) + 1);
  if (limits || range !== 'Past 24h') start.setHours(0, 0, 0, 0);
  const selected = (rows ?? []).filter(
    (row) => row.time >= +start && (limits || !filter || providerId(row) === filter),
  );
  const daily = summarize(selected, price, (row) => day(row.time));
  const { total } = daily;
  const byModel = summarize(selected, price, modelKey).groups;
  const metric = view === 'Tokens' ? 'tokens' : 'cost';
  const series: [string, Totals | undefined][] = [];
  for (const date = new Date(start); +date <= now; date.setDate(date.getDate() + 1)) {
    series.push([day(+date), daily.groups.get(day(+date))]);
    date.setHours(0, 0, 0, 0);
  }
  const max = Math.max(...series.map(([, t]) => t?.[metric] || 0));
  const entries =
    group === 'Model'
      ? [...byModel].sort((a, b) => b[1][metric] - a[1][metric])
      : [...daily.groups].reverse();
  const fields = categories.filter((key) => key !== 'writes' || total.counts.writes > 0);
  return (
    <div className="settings-page activity-page">
      <div className="page-heading">
        <h1>Usage limits</h1>
        <p>Reported usage from saved LM Code chats on this device.</p>
      </div>
      <div className="activity-toolbar">
        {!limits && (
          <>
            <select aria-label="Provider" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All providers</option>
              {[...new Set(rows?.map(providerId))].map((id) => (
                <option key={id} value={id}>
                  {providerName(id)}
                </option>
              ))}
            </select>
            <Switches
              options={['Past 24h', '7 days', '30 days', '90 days']}
              value={range}
              change={setRange}
            />
          </>
        )}
        <Switches options={['Cost', 'Tokens', 'Limits']} value={view} change={setView} />
        <button
          aria-label="Refresh usage"
          onClick={() => {
            setNow(Date.now());
            if (limits) void hub.refresh();
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {!nativeAvailable ? (
        <p>Usage history is available in the desktop app.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p role="status">Loading usage…</p>
      ) : (
        <>
          {saveError && <p role="alert">Changes could not be saved to this device.</p>}
          {limits ? (
            <>
              <h2>Monthly targets</h2>
              <p>All providers since {day(+start)}. Targets track usage without stopping requests.</p>
              {(['tokens', 'cost'] as const).map((key) => (
                <div className="usage-limit" key={key}>
                  <label>
                    {key === 'tokens' ? 'Processed tokens' : 'Estimated cost (USD)'}
                    <input
                      type="number"
                      min="0"
                      step={key === 'tokens' ? 1 : 'any'}
                      placeholder="No target"
                      value={prefs[key] ?? ''}
                      onChange={(e) => {
                        if (e.target.validity.valid)
                          save({ ...prefs, [key]: e.target.value ? +e.target.value : undefined });
                      }}
                    />
                  </label>
                  <strong>{key === 'tokens' ? count(total.tokens) : cost(total)} used</strong>
                  {!!prefs[key] && !(key === 'cost' && total.missing) && (
                    <>
                      <progress max={prefs[key]} value={total[key]} />{' '}
                      {Math.round((total[key] / prefs[key]) * 1000) / 10}%
                    </>
                  )}
                </div>
              ))}
              <h2>Provider limits</h2>
              {statuses.some((s) => s.enabled && s.auth.usageLabel) ? (
                statuses
                  .filter((s) => s.enabled && s.auth.usageLabel)
                  .map((s) => (
                    <p key={s.instanceId}>
                      {s.displayName} · {s.auth.usageLabel}
                    </p>
                  ))
              ) : (
                <p>No connected account has reported a limit.</p>
              )}
            </>
          ) : selected.length ? (
            <>
              <div className="usage-overview">
                <div>
                  <p>{metric === 'cost' ? 'Estimated cost' : 'Processed tokens'}</p>
                  <strong>{metric === 'cost' ? cost(total) : count(total.tokens)}</strong>
                  <p>
                    {byModel.size} {byModel.size === 1 ? 'model' : 'models'} · {count(selected.length)} usage
                    reports
                  </p>
                </div>
                <div>
                  <b>Daily {metric}</b>
                  <div className="usage-chart">
                    {series.map(([date, t]) => (
                      <div
                        key={date}
                        title={date + ' · ' + (t ? (metric === 'cost' ? cost(t) : count(t.tokens)) : '0')}
                      >
                        <span style={{ height: (max && t ? (t[metric] / max) * 100 : 0) + '%' }} />
                      </div>
                    ))}
                  </div>
                  <div className="usage-between">
                    <small>{day(+start)}</small>
                    <small>{day(now)}</small>
                  </div>
                </div>
              </div>
              <div className="usage-totals">
                <div>
                  Processed tokens<b>{count(total.tokens)}</b>
                </div>
                {fields.map((key) => (
                  <div key={key}>
                    {names[key]}
                    <b>{count(total.counts[key])}</b>
                  </div>
                ))}
                <div>
                  Cache savings<b>{total.missing || total.unknownCache ? '—' : money(total.savings)}</b>
                </div>
              </div>
              <h2>{view} by type</h2>
              <div className="usage-stack">
                {fields.map((key) => (
                  <span
                    key={key}
                    data-kind={key}
                    style={{ flexGrow: (metric === 'cost' ? total.costs : total.counts)[key] }}
                  />
                ))}
              </div>
              <div className="usage-legend">
                {fields.map((key) => (
                  <span key={key}>
                    <i data-kind={key} />
                    {names[key]}{' '}
                    {metric === 'cost'
                      ? total.unpriced[key] && total.unpriced[key] === total.counts[key]
                        ? 'Unpriced'
                        : money(total.costs[key])
                      : count(total.counts[key])}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p>No recorded usage in this period.</p>
          )}
          {metric === 'cost' && selected.length > 0 && (
            <p>Estimates use model rates. For subscriptions, this shows equivalent API cost.</p>
          )}
          {!!total.missing && (
            <p className="usage-warning">
              * Cost excludes {count(total.missing)} tokens with missing prices or inconsistent counts.
            </p>
          )}
          {!!total.incomplete && <p>Partial totals include {total.incomplete} incomplete reports.</p>}
          {!!total.unknownCache && (
            <p>
              Cache counts unavailable for {total.unknownCache} reports. Their input uses the normal rate.
            </p>
          )}
          {!!models.size && (
            <button className="usage-edit" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              <SlidersHorizontal size={15} /> Model prices
            </button>
          )}
          {editing && (
            <>
              <p>
                USD per million tokens. Flat overrides apply to all saved history. Supported OpenAI models use
                standard rates, including automatic long-context pricing where applicable. Clear an override
                to restore the default. Blank prices are unknown.
              </p>
              {[...models].map(([id, row]) => (
                <fieldset className="usage-prices" key={id}>
                  <legend>{modelName(row)}</legend>
                  {categories.map((key) => (
                    <label key={key}>
                      {names[key]}
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder={String(defaults({ ...row, input: 0 })[key] ?? '—')}
                        value={prefs.prices[id]?.[key] ?? ''}
                        onChange={(e) => {
                          if (!e.target.validity.valid) return;
                          const next = { ...prefs.prices[id] };
                          if (!e.target.value) delete next[key];
                          else next[key] = +e.target.value;
                          save({ ...prefs, prices: { ...prefs.prices, [id]: next } });
                        }}
                      />
                    </label>
                  ))}
                </fieldset>
              ))}
            </>
          )}
          {!limits && !!selected.length && (
            <>
              <div className="usage-between">
                <h2>Breakdown</h2>
                <Switches options={['Model', 'Day']} value={group} change={setGroup} />
              </div>
              <table>
                <thead>
                  <tr>
                    <th>{group}</th>
                    <th>Cost</th>
                    <th>Share</th>
                    <th>Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(([key, t]) => (
                    <tr key={key}>
                      <td>{group === 'Model' ? modelName(models.get(key)!) : key}</td>
                      <td>{cost(t)}</td>
                      <td>{total[metric] ? ((100 * t[metric]) / total[metric]).toFixed(1) + '%' : '—'}</td>
                      <td>{count(t.tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </div>
  );
}
