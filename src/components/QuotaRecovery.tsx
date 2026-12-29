import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { loadThreadSettings } from '../lib/threadSettings';
import type { ProviderAuthStatus, RunRecord } from '../lib/types';

export function quotaReset(auth: ProviderAuthStatus, now: number) {
  const limits = (auth.usageWindows ?? []).filter(w => w.usedPercent >= 100);
  if (!limits.length || limits.some(w => !w.resetsAt || !Number.isSafeInteger(w.resetsAt * 1000) || w.resetsAt * 1000 <= now)) return null;
  return Math.max(...limits.map(w => w.resetsAt! * 1000));
}

// Only the visible thread owns a send callback and its current model/permissions.
// A saved deadline can survive a reload, but a different turn can never inherit it.
export function QuotaRecovery({ run, account, blocked, onSend, onSnooze }: {
  run: RunRecord; account: string; blocked: boolean; onSend: () => Promise<void>; onSnooze: (time: number) => Promise<void>;
}) {
  const key = 'lmcode.limit.' + run.conversationId;
  const [deadline, setDeadline] = useState<number>();
  const [armed, setArmed] = useState(false);
  const [unknownReset, setUnknownReset] = useState(false);
  const [error, setError] = useState('');
  const actions = useRef({ onSend, onSnooze });
  actions.current = { onSend, onSnooze };
  function save(time: number, resume: boolean) {
    localStorage.setItem(key, JSON.stringify({ run: run.id, account, time, resume }));
    setArmed(resume);
  }
  useEffect(() => {
    let live = true;
    async function load() {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (saved?.run === run.id && saved.account === account && Number.isSafeInteger(saved.time)) {
        setDeadline(saved.time);
        setArmed(saved.resume === true);
        return;
      }
      const status = await api.probeProviderInstance(account);
      if (!live || status.instanceId !== account) return;
      const time = quotaReset(status.auth, Date.now());
      if (!time) { setUnknownReset(true); return; }
      const defaults = loadThreadSettings();
      setDeadline(time);
      save(time, defaults.resumeAfterUsageLimits);
      if (defaults.snoozeUntilLimitsReset) await actions.current.onSnooze(time);
    }
    void load().catch(e => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [key, run.id, account]);

  useEffect(() => {
    if (!armed || !deadline || blocked) return;
    let live = true;
    let timer: number;
    const time = deadline;
    async function wake() {
      if (time > Date.now()) {
        timer = window.setTimeout(wake, Math.min(time - Date.now(), 2_000_000_000));
        return;
      }
      if (!live) return;
      try {
        const [latest, pending] = await Promise.all([
          api.getConversationRun(run.conversationId), api.getPendingTurn(run.conversationId),
        ]);
        if (!live) return;
        const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (saved?.run !== run.id || saved.account !== account || saved.time !== deadline || saved.resume !== true) {
          setArmed(false);
          return;
        }
        save(time, false);
        if (pending || latest?.id !== run.id || latest.status !== 'failed' || latest.modelProvider !== account) return;
        await actions.current.onSend();
      } catch (e) { if (live) { setArmed(false); setError(errorMessage(e)); } }
    }
    timer = window.setTimeout(wake, 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [armed, deadline, blocked, key, account, run.id, run.conversationId]);

  if (unknownReset) return <div className="preview-banner" role="status">
    {account} · No reset time reported. Check your quota before continuing.
    <button type="button" disabled={blocked} onClick={() => void onSend().catch(e => setError(errorMessage(e)))}>Continue now</button>
    {error}
  </div>;
  if (!deadline) return error ? <p role="status">Could not check usage limits. {error}</p> : null;
  return <div className="preview-banner" role="status">
    {account} · Usage reset · {new Date(deadline).toLocaleString()}
    {blocked ? ' · Automatic sending paused. Review the thread and composer.' : armed ? ' · Will send “Continue” in this open thread.' : ''}
    <button type="button" disabled={blocked && !armed} onClick={() => save(deadline, !armed)}>{armed ? 'Cancel auto-resume' : 'Resume at reset'}</button>
    <button type="button" disabled={deadline <= Date.now()} onClick={() => void onSnooze(deadline).catch(e => setError(errorMessage(e)))}>Snooze until reset</button>
    {error}
  </div>;
}
