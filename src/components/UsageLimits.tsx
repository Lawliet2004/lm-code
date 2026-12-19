import { useEffect, useState } from 'react';
import type { ProviderHub } from '../hooks/useProviderHub';
import { api, errorMessage } from '../lib/api';
import type { QuotaWindow } from '../lib/usage';
import { ProviderIcon } from '../settings/providers/ProviderIcon';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const resetDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function AntigravityLimits({ instanceId, refresh }: { instanceId: string; refresh: number }) {
  const [windows, setWindows] = useState<QuotaWindow[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setWindows(undefined);
    setError('');
    // Defer the launch so a StrictMode remount cannot start two CLI checks.
    queueMicrotask(async () => {
      if (!active) return;
      try {
        const limits = await api.antigravityUsageLimits(instanceId);
        if (active) setWindows(limits);
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    });
    return () => {
      active = false;
    };
  }, [instanceId, refresh]);

  if (error) return <p className="preference-desc">{error}</p>;
  if (!windows)
    return (
      <p role="status" className="preference-desc">
        Checking quota…
      </p>
    );
  if (!windows.length) return <p className="preference-desc">No quota reported.</p>;
  return windows.map(({ group, window, remainingFraction, resetTime }, index) => {
    const label = group + ' · ' + (window === 'weekly' ? 'Weekly' : window);
    const reset = resetTime ? Date.parse(resetTime) : NaN;
    return (
      <div className="usage-window" key={index}>
        <div className="usage-line">
          <span>{label}</span>
          <strong>{percent.format(remainingFraction)} left</strong>
        </div>
        <meter aria-label={label + ' remaining'} value={remainingFraction} min={0} max={1} />
        {Number.isFinite(reset) && <small>Resets {resetDate.format(reset)}</small>}
      </div>
    );
  });
}

export function ProviderLimits({ hub, refresh }: { hub: ProviderHub; refresh: number }) {
  const accounts = (hub.snapshot?.statuses ?? []).filter(
    (s) =>
      s.driver !== 'lmcode' &&
      (s.connected || (s.enabled && (s.auth.usageLabel || s.auth.status === 'authenticated'))),
  );
  return (
    <section className="preference-section" aria-labelledby="provider-limits">
      <div className="preference-section-heading">
        <h2 id="provider-limits">Provider limits</h2>
        <p>Account quotas include activity outside LM Code.</p>
      </div>
      {hub.error && (
        <p className="settings-error" role="alert">
          {hub.error}
        </p>
      )}
      {hub.loading ? (
        <p className="preference-desc" role="status">
          Checking accounts…
        </p>
      ) : accounts.length ? (
        <div className="preference-group">
          {accounts.map((s) => (
            <section className="usage-account" key={s.instanceId} aria-label={s.displayName}>
              <div className="usage-identity">
                <ProviderIcon driver={s.driver} />
                <strong>{s.displayName}</strong>
                {s.auth.planLabel && <small>{s.auth.planLabel}</small>}
              </div>
              {s.verification ? (
                <p className="preference-desc">Account verification required.</p>
              ) : s.driver === 'antigravity' && !s.auth.usageLabel ? (
                <AntigravityLimits instanceId={s.instanceId} refresh={refresh} />
              ) : (
                <p className="preference-desc">{s.auth.usageLabel || 'No quota reported.'}</p>
              )}
            </section>
          ))}
        </div>
      ) : (
        !hub.error && <p className="preference-desc">No connected accounts to check.</p>
      )}
    </section>
  );
}
