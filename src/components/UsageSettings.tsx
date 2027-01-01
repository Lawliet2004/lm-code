import { formatTime } from '../lib/clock';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ProviderConnection } from '../lib/types';
import {
  axisMax,
  categories,
  chartSeries,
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
import { OptionSelect } from './ui/OptionSelect';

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

const count = (n: number) => n.toLocaleString('en-US');
const money = (n: number) =>
  n > 0 && n < 0.000001
    ? '<$0.000001'
    : n.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: Math.abs(n) < 1 ? 6 : 2,
      });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format;
const hour = (time: number | Date) => formatTime(time);
const metrics = { Turns: 'turns', Tokens: 'tokens', Cost: 'cost' } as const;
type View = keyof typeof metrics | 'Limits';
type Metric = (typeof metrics)[keyof typeof metrics];
// Always K / M / B: regional grouping such as 4,25,92,886 is easy to misread.
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const labels = { turns: 'Chat turns', tokens: 'Reported tokens', cost: 'Estimated API cost' };

function available(t: Totals, metric: Metric) {
  if (metric === 'cost') return t.apiTokens > t.missing;
  if (metric === 'tokens') return !t.turns || t.unreported < t.turns;
  return true;
}

function display(t: Totals, metric: Metric) {
  if (metric === 'turns') return count(t.turns);
  if (!available(t, metric)) return metric === 'cost' && t.apiTokens ? 'Unpriced' : '—';
  if (metric === 'tokens') return compact.format(t.tokens);
  return money(t.cost) + (t.missing || t.apiUnreported ? ' *' : '');
}

interface Series {
  key: string;
  name: string;
  groups: Map<string, Totals>;
}

function UsageChart({
  metric,
  total,
  times,
  groups,
  series,
  hourly,
}: {
  metric: Metric;
  total: Totals;
  times: number[];
  groups: Map<string, Totals>;
  series: (Series & { slot: number })[];
  hourly: boolean;
}) {
  const [hover, setHover] = useState<number>();
  const value = (t?: Totals) => (t && available(t, metric) ? t[metric] : 0);
  const max = Math.max(...times.map((time) => value(groups.get(String(time)))));
  const top = axisMax(max, 4, metric !== 'cost');
  const tick = (n: number) =>
    metric === 'cost' ? (n < 1 && n > 0 ? '$' + +n.toPrecision(2) : '$' + compact.format(n)) : compact.format(n);
  const date = hourly ? hour : day;
  const ticks = times.length === 7 ? 7 : 4;
  const unavailable = !available(total, metric);
  const shown = series.filter((s) => times.some((time) => value(s.groups.get(String(time))) > 0));
  const reread = total.tokens ? Math.round((100 * total.counts.cached) / total.tokens) : 0;
  const hoverTime = hover == null ? undefined : times[hover];
  const hovered = hoverTime == null ? undefined : groups.get(String(hoverTime));
  return (
    <div className="preference-group usage-chart">
      <div className="usage-headline">
        <span>{labels[metric]}</span>
        <strong title={metric === 'tokens' && !unavailable ? count(total.tokens) + ' tokens' : undefined}>
          {unavailable ? 'Unavailable' : display(total, metric)}
        </strong>
        {metric === 'tokens' && !unavailable && total.requests > 0 && (
          <p>
            {count(total.requests)} model {total.requests === 1 ? 'request' : 'requests'}, and each one re-sends
            the thread.
            {reread > 0 &&
              ` ${reread}% of these tokens (${compact.format(total.counts.cached)}) were re-read from cache. New input and output: ${compact.format(total.tokens - total.counts.cached)}.`}
          </p>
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
        <>
          {shown.length > 1 && (
            <ul className="usage-legend" aria-label="Chart legend">
              {shown.map((s) => (
                <li key={s.key}>
                  <i data-series={s.slot} />
                  {s.name}
                </li>
              ))}
            </ul>
          )}
          <div
            className="usage-plot"
            role="img"
            aria-label={labels[metric] + ' by ' + (hourly ? 'hour' : 'day')}
            onMouseLeave={() => setHover(undefined)}
          >
            <div className="usage-grid" aria-hidden="true">
              {[4, 3, 2, 1, 0].map((line) => (
                <span key={line}>{tick((top * line) / 4)}</span>
              ))}
            </div>
            <div className="usage-bars" data-dense={times.length > 30}>
              {times.map((time, index) => {
                const parts = shown
                  .map((s) => ({ ...s, n: value(s.groups.get(String(time))) }))
                  .filter((s) => s.n > 0);
                return (
                  <div key={time} data-active={hover === index || undefined} onMouseEnter={() => setHover(index)}>
                    {parts.map((s) => (
                      <span key={s.key} data-series={s.slot} style={{ height: (s.n / top) * 100 + '%' }} />
                    ))}
                  </div>
                );
              })}
            </div>
            <div className="usage-axis" data-week={ticks === 7}>
              {Array.from({ length: ticks }, (_, i) => (
                <span key={i}>{date(times[Math.round((i * (times.length - 1)) / (ticks - 1))])}</span>
              ))}
            </div>
            {hover != null && hoverTime != null && (
              <div
                className="usage-tooltip"
                data-side={hover > times.length / 2 ? 'left' : 'right'}
                style={{ '--at': (hover + 0.5) / times.length } as CSSProperties}
              >
                <strong>{date(hoverTime)}</strong>
                {shown.map((s) => {
                  const t = s.groups.get(String(hoverTime));
                  return t && value(t) > 0 ? (
                    <div key={s.key}>
                      <i data-series={s.slot} />
                      <span>{s.name}</span>
                      <b>{display(t, metric)}</b>
                    </div>
                  ) : null;
                })}
                {!value(hovered) && <span>No activity</span>}
              </div>
            )}
          </div>
        </>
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

function UsageNotes({ total, cost = false }: { total: Totals; cost?: boolean }) {
  return (
    <div className="usage-notes">
      {!!total.unreported && (
        <p>
          {count(total.unreported)} {total.unreported === 1 ? 'turn has' : 'turns have'} no saved token
          counts. These turns appear only in activity totals.
        </p>
      )}
      {cost && !!total.missing && (
        <p>* Cost excludes {compact.format(total.missing)} API tokens with missing prices or inconsistent counts.</p>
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
  const colored = useMemo(() => chartSeries(history), [history]);
  const slotOf = (row: UsageRow) => colored.indexOf(modelKey(row));
  const series = [...colored.keys(), -1].flatMap((slot) => {
    const rows = selected.filter((row) => slotOf(row) === slot);
    if (!rows.length) return [];
    const source = sources.get(providerKey(rows[0]))?.name;
    const name = slot < 0 ? 'Other models' : `${rows[0].model.split('/').pop() || 'Provider default'} · ${source}`;
    return [{ key: String(slot), slot, name, groups: summarize(rows, price, bucket).groups }];
  });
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
          <h1>Usage</h1>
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
            : 'What your LM Code threads used on this device.'}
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
                <OptionSelect label="Provider" value={source} onChange={(e) => setFilter(e)}>
                  <option value="">All providers</option>
                  {[...sources].map(([id, info]) => (
                    <option key={id} value={id}>
                      {info.name}
                    </option>
                  ))}
                </OptionSelect>
                <OptionSelect
                  label="Date range"
                  value={range}
                  onChange={(e) => setRange(e as Period)}
                >
                  {periods.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </OptionSelect>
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
              <UsageNotes total={total} cost />
            </>
          ) : !selected.length ? (
            <p className="panel-empty">No recorded usage in this period.</p>
          ) : (
            <>
              <section className="preference-section" aria-label="Activity">
                <UsageChart
                  metric={metric}
                  total={total}
                  times={times}
                  groups={groups}
                  series={series}
                  hourly={hourly}
                />
                <UsageNotes total={total} />
              </section>
              <section className="preference-section" aria-labelledby="usage-breakdown">
                <div className="preference-section-heading usage-line">
                  <h2 id="usage-breakdown">Breakdown</h2>
                  <OptionSelect label="Group by" value={group} onChange={(e) => setGroup(e)}>
                    <option value="Model">By model</option>
                    <option value="Provider">By provider</option>
                    <option value="Day">{hourly ? 'By hour' : 'By day'}</option>
                  </OptionSelect>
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
                            <td title={t.tokens ? count(t.tokens) + ' tokens' : undefined}>{display(t, 'tokens')}</td>
                            <td>{display(t, 'cost')}</td>
                            <td className="usage-share">
                              {share == null ? '—' : (
                                <span className="usage-meter" style={{ '--share': share + '%' } as CSSProperties}>
                                  {share.toFixed(share < 10 ? 1 : 0)}%
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="preference-footnote">
                  Estimates cover direct API calls only. A dash means no count or cost is available.
                  {!!total.missing &&
                    ` * Cost excludes ${compact.format(total.missing)} API tokens with missing prices or inconsistent counts.`}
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
                          <span title={count(total.counts[key])}>{compact.format(total.counts[key])}</span>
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
