import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ProviderConnection } from '../lib/types';
import {
  categories,
  usageSources,
  isApi,
  modelKey,
  periods,
  periodStart,
  providerKey,
  summarize,
  timeBuckets,
  type Period,
  type Prices,
  type Totals,
  type UsageRow,
} from '../lib/usage';
import { ProviderIcon } from '../settings/providers/ProviderIcon';
import { ProviderLimits } from './UsageLimits';
import './UsageSettings.css';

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
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format;
const hour = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format;
const metrics = { Turns: 'turns', Tokens: 'tokens', Cost: 'cost' } as const;
type View = keyof typeof metrics | 'Limits';
type Metric = (typeof metrics)[keyof typeof metrics];
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const labels = { turns: 'Chat turns', tokens: 'Reported tokens', cost: 'Estimated API cost' };

function available(t: Totals, metric: Metric) {
  if (metric === 'cost') return t.apiTokens > t.missing;
  if (metric === 'tokens') return !t.turns || t.unreported < t.turns;
  return true;
}

function display(t: Totals, metric: Metric) {
  if (metric === 'turns') return count(t.turns);
  if (!available(t, metric)) return metric === 'cost' && t.apiTokens ? 'Unpriced' : '—';
  if (metric === 'tokens') return count(t.tokens);
  return money(t.cost) + (t.missing || t.apiUnreported ? ' *' : '');
}

function UsageChart({
  metric,
  total,
  times,
  groups,
  hourly,
}: {
  metric: Metric;
  total: Totals;
  times: number[];
  groups: Map<string, Totals>;
  hourly: boolean;
}) {
  const [hover, setHover] = useState<number>();
  const values = times.map((time) => groups.get(String(time)));
  const max = Math.max(...values.map((t) => t?.[metric] ?? 0));
  const date = hourly ? hour : day;
  const ticks = times.length === 7 ? 7 : 4;
  const hovered = hover == null ? undefined : values[hover];
  const summary = display(total, metric);
  const unavailable = !available(total, metric);
  return (
    <div className="preference-group usage-chart">
      <div className="usage-line">
        <div>
          <span>{labels[metric]}</span>
          <strong>{unavailable ? 'Unavailable' : summary}</strong>
        </div>
        {!unavailable && hover != null && times[hover] != null && (
          <span>
            {date(times[hover])} · {hovered ? display(hovered, metric) : '0'}
          </span>
        )}
      </div>
      {unavailable ? (
        <p className="preference-desc">
          {metric === 'tokens'
            ? 'No token counts were saved for these turns.'
            : total.apiTokens
              ? 'Set model prices below to estimate the cost of these API calls.'
              : 'No direct API calls with reported tokens in this selection.'}
        </p>
      ) : (
        <div
          className="usage-plot"
          role="img"
          aria-label={labels[metric] + ' by ' + (hourly ? 'hour' : 'day')}
          onMouseLeave={() => setHover(undefined)}
        >
          <div className="usage-bars" data-dense={times.length > 30}>
            {times.map((time, index) => {
              const t = values[index];
              const n = t?.[metric] ?? 0;
              const amount = t ? display(t, metric) : '0';
              return (
                <div key={time} onMouseEnter={() => setHover(index)} title={date(time) + ' · ' + amount}>
                  {times.length === 7 && t && (
                    <small>{metric === 'tokens' && n > 0 ? compact.format(n) : amount}</small>
                  )}
                  {n > 0 && <span style={{ height: (n / max) * 100 + '%' }} />}
                </div>
              );
            })}
          </div>
          <div className="usage-axis" data-week={ticks === 7}>
            {Array.from({ length: ticks }, (_, i) => (
              <span key={i}>{date(times[Math.round((i * (times.length - 1)) / (ticks - 1))])}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function MonthlyTargets({
  prefs,
  save,
  total,
  start,
}: {
  prefs: Preferences;
  save: (next: Preferences) => void;
  total: Totals;
  start: number;
}) {
  return (
    <section className="preference-section" aria-labelledby="usage-targets">
      <div className="preference-section-heading">
        <h2 id="usage-targets">Monthly targets</h2>
        <p>All providers since {day(start)}. These targets never stop requests.</p>
      </div>
      <div className="preference-group">
        {(['tokens', 'cost'] as const).map((key) => {
          const label = key === 'tokens' ? 'Processed tokens' : 'Estimated API cost (USD)';
          const target = prefs[key];
          const value = display(total, key);
          const unknown = !available(total, key);
          const partial =
            key === 'tokens' ? total.unreported || total.incomplete : total.missing || total.apiUnreported;
          const ratio = target && !unknown && !partial ? total[key] / target : undefined;
          return (
            <div className="preference-row usage-target" key={key}>
              <div className="preference-copy">
                <label htmlFor={'target-' + key}>{label}</label>
                <p>
                  {unknown ? 'Unavailable' : value + ' used'}
                  {ratio != null && ' · ' + Math.round(ratio * 1000) / 10 + '%'}
                </p>
                {ratio != null && <progress aria-label={label} max={target} value={total[key]} />}
              </div>
              <input
                id={'target-' + key}
                type="number"
                min="0"
                step={key === 'tokens' ? 1 : 'any'}
                placeholder="No target"
                value={target ?? ''}
                onChange={(e) => {
                  if (e.target.validity.valid)
                    save({ ...prefs, [key]: e.target.value ? +e.target.value : undefined });
                }}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function UsageNotes({ total }: { total: Totals }) {
  return (
    <div className="usage-notes">
      {!!total.unreported && (
        <p>
          {count(total.unreported)} {total.unreported === 1 ? 'turn has' : 'turns have'} no saved token
          counts. These turns appear only in activity totals.
        </p>
      )}
      {!!total.missing && (
        <p>* Cost excludes {count(total.missing)} API tokens with missing prices or inconsistent counts.</p>
      )}
      {!!total.incomplete && (
        <p>
          Token totals include {count(total.incomplete)} incomplete{' '}
          {total.incomplete === 1 ? 'report' : 'reports'}.
        </p>
      )}
      {!!total.unknownCache && (
        <p>Input includes tokens with unknown cache status. API estimates use the uncached rate for them.</p>
      )}
    </div>
  );
}

export function UsageSettings({ providers, hub }: { providers: ProviderConnection[]; hub: ProviderHub }) {
  const [prefs, setPrefs] = useState(load);
  const [saveError, setSaveError] = useState(false);
  const [rows, setRows] = useState<UsageRow[]>();
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [view, setView] = useState<View>('Turns');
  const [range, setRange] = useState<Period>('7 days');
  const [group, setGroup] = useState('Model');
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
    setLoading(true);
    setError('');
    api
      .usageHistory(periodStart(now, '90 days'))
      .then((data) => {
        if (active) setRows(data);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [now]);

  const { sources, history, defaults } = useMemo(
    () => usageSources(rows ?? [], providers, hub.snapshot),
    [rows, providers, hub.snapshot],
  );
  const price = (row: UsageRow) => (isApi(row) ? { ...defaults(row), ...prefs.prices[modelKey(row)] } : {});
  const limits = view === 'Limits';
  const metric = view === 'Limits' ? 'tokens' : metrics[view];
  const start = periodStart(now, limits ? 'Month' : range);
  const hourly = !limits && range === 'Past 24h';
  const source = sources.has(filter) ? filter : '';
  const selected = history.filter(
    (row) => row.time >= start && row.time <= now && (limits || !source || providerKey(row) === source),
  );
  const { times, key: bucket } = timeBuckets(start, now, hourly);
  const { total, groups } = summarize(selected, price, bucket);
  const groupByTime = group === 'Day';
  const models = new Map(selected.map((row) => [modelKey(row), row]));
  const byModel = summarize(selected, price, modelKey).groups;
  const pricedModels = [...models].filter(([id]) => byModel.get(id)!.apiTokens > 0);
  const entries = groupByTime
    ? [...groups].sort(([a], [b]) => Number(b) - Number(a))
    : [...(group === 'Provider' ? summarize(selected, price, providerKey).groups : byModel)].sort(
        (a, b) => b[1][metric] - a[1][metric] || b[1].turns - a[1].turns,
      );
  const fields = categories.filter((key) => key !== 'writes' || total.counts.writes > 0);
  const groupLabel = groupByTime && hourly ? 'Hour' : group;
  return (
    <div className="settings-page usage-page">
      <div className="page-heading">
        <div className="usage-line">
          <h1>Usage limits</h1>
          {nativeAvailable && (
            <button
              className="secondary"
              aria-label="Refresh usage"
              title="Refresh usage"
              disabled={loading || (limits && hub.loading)}
              onClick={() => {
                setNow(Date.now());
                if (limits) void hub.refresh();
              }}
            >
              <RefreshCw size={15} />
            </button>
          )}
        </div>
        <p>
          {limits
            ? 'Account quotas and monthly targets for this device.'
            : 'Activity from saved LM Code chats on this device.'}
        </p>
      </div>
      {!nativeAvailable ? (
        <p className="preference-desc">Usage history is available in the desktop app.</p>
      ) : (
        <>
          <div className="usage-toolbar">
            <div className="segmented" role="group" aria-label="Usage view">
              {(['Turns', 'Tokens', 'Cost', 'Limits'] as const).map((item) => (
                <button
                  key={item}
                  className="segment"
                  aria-pressed={item === view}
                  onClick={() => setView(item)}
                >
                  <span>{item}</span>
                </button>
              ))}
            </div>
            {!limits && (
              <div className="usage-filters">
                <select aria-label="Provider" value={source} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">All providers</option>
                  {[...sources].map(([id, info]) => (
                    <option key={id} value={id}>
                      {info.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Date range"
                  value={range}
                  onChange={(e) => setRange(e.target.value as Period)}
                >
                  {periods.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {saveError && (
            <p role="alert" className="settings-error">
              Changes could not be saved to this device.
            </p>
          )}
          {limits && <ProviderLimits hub={hub} refresh={now} />}
          {error ? (
            <p role="alert" className="settings-error">
              {error}
            </p>
          ) : !rows ? (
            <p role="status" className="preference-desc">
              Loading usage…
            </p>
          ) : limits ? (
            <>
              <MonthlyTargets prefs={prefs} save={save} total={total} start={start} />
              <UsageNotes total={total} />
            </>
          ) : !selected.length ? (
            <p className="panel-empty">No recorded usage in this period.</p>
          ) : (
            <>
              <section className="preference-section" aria-label="Activity">
                <UsageChart metric={metric} total={total} times={times} groups={groups} hourly={hourly} />
                <UsageNotes total={total} />
              </section>
              <section className="preference-section" aria-labelledby="usage-breakdown">
                <div className="preference-section-heading usage-line">
                  <h2 id="usage-breakdown">Breakdown</h2>
                  <select aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value)}>
                    <option value="Model">By model</option>
                    <option value="Provider">By provider</option>
                    <option value="Day">{hourly ? 'By hour' : 'By day'}</option>
                  </select>
                </div>
                <div className="preference-group">
                  <table aria-label={'Usage by ' + groupLabel.toLowerCase()}>
                    <thead>
                      <tr>
                        <th scope="col">{groupLabel}</th>
                        <th scope="col">Turns</th>
                        <th scope="col">Tokens</th>
                        <th scope="col">Est. API cost</th>
                        <th
                          scope="col"
                          className="usage-share"
                          title={'Share of ' + labels[metric].toLowerCase()}
                        >
                          {view === 'Turns' ? 'Turn' : view === 'Tokens' ? 'Token' : 'Cost'} share
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map(([key, t]) => {
                        const model = group === 'Model' ? models.get(key) : undefined;
                        const info = sources.get(model ? providerKey(model) : key);
                        const date = hourly ? hour : day;
                        const share =
                          total[metric] && available(t, metric)
                            ? (100 * t[metric]) / total[metric]
                            : undefined;
                        return (
                          <tr key={key}>
                            <th scope="row">
                              {info ? (
                                <div className="usage-identity">
                                  <ProviderIcon driver={info.icon} />
                                  <div>
                                    {model ? model.model || 'Provider default' : info.name}
                                    {model && (
                                      <>
                                        {' '}
                                        <small>{info.name}</small>
                                      </>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                date(Number(key))
                              )}
                            </th>
                            <td>{count(t.turns)}</td>
                            <td>{display(t, 'tokens')}</td>
                            <td>{display(t, 'cost')}</td>
                            <td className="usage-share">{share == null ? '—' : share.toFixed(1) + '%'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="preference-footnote">
                  Estimates cover direct API calls only. A dash means no count or cost is available.
                </p>
              </section>
              {total.tokens > 0 && (
                <div className="preference-group">
                  <details>
                    <summary>Token details</summary>
                    <div className="settings-details-body">
                      <div className="usage-stack" aria-hidden="true">
                        {fields.map((key) => (
                          <span key={key} data-kind={key} style={{ flexGrow: total.counts[key] }} />
                        ))}
                      </div>
                      <div className="usage-line">
                        <span>Type</span>
                        <span>Tokens</span>
                        {total.apiTokens > 0 && <span>Est. API cost</span>}
                      </div>
                      {fields.map((key) => (
                        <div key={key} className="usage-line">
                          <span>
                            <i data-kind={key} />
                            {names[key]}
                          </span>
                          <span>{count(total.counts[key])}</span>
                          {total.apiTokens > 0 && (
                            <span>
                              {!total.apiCounts[key]
                                ? '—'
                                : total.unpriced[key] === total.apiCounts[key]
                                  ? 'Unpriced'
                                  : money(total.costs[key]) + (total.unpriced[key] ? ' *' : '')}
                            </span>
                          )}
                        </div>
                      ))}
                      {total.apiTokens > 0 && !total.missing && !total.unknownCache && (
                        <div className="usage-line">
                          <span>Estimated cache savings</span>
                          {money(total.savings)}
                        </div>
                      )}
                    </div>
                  </details>
                  {!!pricedModels.length && (
                    <details>
                      <summary>
                        <SlidersHorizontal size={15} />
                        Model prices
                      </summary>
                      <div className="settings-details-body">
                        <p className="preference-desc">
                          USD per million tokens for the API models shown above. Changes apply to all saved
                          history for that provider and model. Clear a price to restore its default. A dash
                          means no rate is available.
                        </p>
                        {pricedModels.map(([id, row]) => (
                          <fieldset key={id}>
                            <legend>
                              {row.model} · {sources.get(providerKey(row))?.name}
                            </legend>
                            <div className="usage-prices">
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
                            </div>
                          </fieldset>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
