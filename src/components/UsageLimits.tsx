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

function Quota({ label, remaining, reset }: { label: string; remaining: number; reset?: number }) {
  const level = remaining <= 0 ? 'empty' : remaining < 0.2 ? 'low' : undefined;
  return (
    <div className="usage-window" data-level={level}>
      <div className="usage-line">
        <span>{label}</span>
        <strong>{percent.format(remaining)} left</strong>
      </div>
      <meter aria-label={label + ' remaining'} value={remaining} min={0} max={1} />
      {reset != null && Number.isFinite(reset) && <small>Resets {resetDate.format(reset)}</small>}
    </div>
  );
}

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
  return (
    <div className="usage-windows">
      {windows.map(({ group, window, remainingFraction, resetTime }, index) => (
        <Quota
          key={index}
          label={group + ' · ' + (window === 'weekly' ? 'Weekly' : window)}
          remaining={remainingFraction}
          reset={resetTime ? Date.parse(resetTime) : undefined}
        />
      ))}
    </div>
  );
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
              ) : s.auth.usageWindows?.length ? (
                <div className="usage-windows">
                  {s.auth.usageWindows.map((w) => (
                    <Quota
                      key={w.label}
                      label={w.label + ' window'}
                      remaining={Math.max(0, 1 - w.usedPercent / 100)}
                      reset={w.resetsAt ? w.resetsAt * 1000 : undefined}
                    />
                  ))}
                </div>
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
