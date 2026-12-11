import { useEffect, useRef, useState } from 'react';
import { Minimize2 } from 'lucide-react';
import type { ContextUsage, PreflightBreakdown } from '../lib/types';

/* Radius chosen so the circumference is ~100, letting stroke-dashoffset map
   directly onto percentages. */
const RING_RADIUS = 15.9155;

function fmt(value: number) {
  return value.toLocaleString('en-US');
}

function ContextRing({ percent, size, stroke }: { percent: number | null; size: number; stroke: number }) {
  return (
    <span className="context-ring" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 36 36" width={size} height={size}>
        <circle className="context-ring-track" cx="18" cy="18" r={RING_RADIUS} fill="none" strokeWidth={stroke} />
        <circle
          className="context-ring-fill"
          cx="18"
          cy="18"
          r={RING_RADIUS}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray="100"
          strokeDashoffset={100 - (percent ?? 0)}
          transform="rotate(-90 18 18)"
        />
      </svg>
      {size > 24 && (
        <span className={`context-ring-value ${percent === null ? 'is-idle' : ''}`}>
          {percent !== null ? percent : '—'}
        </span>
      )}
    </span>
  );
}

type ContextControlProps = {
  conversationId: string;
  usage?: ContextUsage;
  busy: boolean;
  preview?: PreflightBreakdown;
  onCompact?: () => void;
  compacting?: boolean;
};

// Remount session-owned controls so transient popover state stays scoped to one chat.
export function ContextControl(props: ContextControlProps) {
  return <SessionContextControl key={props.conversationId} {...props} />;
}

function SessionContextControl({ conversationId, usage, preview, busy, onCompact, compacting }: ContextControlProps) {
  const [pinned, setPinned] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pinned) return;
    function handlePointerDown(event: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setPinned(false);
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [pinned]);

  const inputTokens = preview?.total ?? usage?.inputTokens;
  const capacity = preview?.contextLength ?? usage?.contextLength;
  const reserveTokens = preview?.responseReserve ?? usage?.responseReserve ?? 0;
  const percent = inputTokens !== undefined && capacity ? Math.min(100, Math.round((inputTokens / capacity) * 100)) : null;
  const level = percent === null ? 'idle' : percent >= 85 ? 'high' : percent >= 60 ? 'mid' : 'low';

  const inputShare = inputTokens !== undefined && capacity ? Math.min(100, (inputTokens / capacity) * 100) : 0;
  const reserveShare = capacity ? Math.min(Math.max(0, 100 - inputShare), (reserveTokens / capacity) * 100) : 0;
  const remainingTokens =
    inputTokens !== undefined && capacity !== undefined ? Math.max(0, capacity - inputTokens - reserveTokens) : null;

  return (
    <div
      ref={containerRef}
      className={`context-control context-${level} ${pinned ? 'is-open' : ''}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && pinned) {
          event.preventDefault();
          event.stopPropagation();
          setPinned(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="context-trigger"
        aria-expanded={pinned}
        aria-haspopup="dialog"
        aria-label={
          preview
            ? 'Draft context details'
            : percent === null
              ? 'Context usage details'
              : `Context ${percent}% used — hover or click for details`
        }
        onClick={() => setPinned(p => !p)}
      >
        <ContextRing percent={percent} size={18} stroke={3.2} />
      </button>

      <div className="context-popover" role="dialog" aria-label="Context usage">
        <div className="context-popover-head">
          <ContextRing percent={percent} size={44} stroke={4.2} />
          <div className="context-popover-title">
            <div className="context-popover-title-row">
              <strong>Context window</strong>
              <span className={`context-status-pill context-status-${level}`}>
                {percent !== null ? `${percent}% used` : 'Idle'}
              </span>
            </div>
            <small>
              {inputTokens !== undefined && capacity !== undefined
                ? `${preview ? 'Draft · ' : ''}${fmt(inputTokens)} / ${fmt(capacity)} tokens`
                : 'No usage measured yet'}
            </small>
          </div>
        </div>

        {inputTokens !== undefined && capacity !== undefined && capacity > 0 && (
          <div className="context-meter-block">
            <div className="context-meter-track" aria-hidden="true">
              <span className="context-meter-input" style={{ width: `${inputShare}%` }} />
              {reserveShare > 0 && (
                <span className="context-meter-reserve" style={{ width: `${reserveShare}%` }} />
              )}
            </div>
            <div className="context-meter-legend">
              <span>
                <i className="context-legend-dot input" aria-hidden="true" />
                Input {fmt(inputTokens)}
              </span>
              {reserveTokens > 0 && (
                <span>
                  <i className="context-legend-dot reserve" aria-hidden="true" />
                  Reserve {fmt(reserveTokens)}
                </span>
              )}
              {remainingTokens !== null && (
                <span className="context-meter-free">{fmt(remainingTokens)} free</span>
              )}
            </div>
          </div>
        )}

        {preview ? (
          <>
            <dl
              className="context-breakdown"
              aria-label={preview.exact ? 'Draft token breakdown' : 'Estimated draft token breakdown'}
            >
              <dt>Chat history</dt><dd>{fmt(preview.history)}</dd>
              <dt>Instructions</dt><dd>{fmt(preview.instructions)}</dd>
              <dt>Tool definitions</dt><dd>{fmt(preview.tools)}</dd>
              {!!preview.scratchpad && (
                <>
                  <dt>Additional context</dt><dd>{fmt(preview.scratchpad)}</dd>
                </>
              )}
              <dt>Your draft</dt><dd>{fmt(preview.draft)}</dd>
              <dt>Reserved for reply</dt><dd>{fmt(preview.responseReserve)}</dd>
            </dl>
            {preview.notice && <p className="context-note">{preview.notice}</p>}
          </>
        ) : usage ? (
          <>
            <p className="context-detail">
              {usage.estimated ? 'Estimated: ' : ''}
              {fmt(usage.inputTokens)} input + {fmt(usage.responseReserve)} reserved / {fmt(usage.contextLength)} tokens
            </p>
            <p className="context-note">
              The response reserve is an output allowance, not stored conversation history.
            </p>
          </>
        ) : (
          <p className="context-empty-copy">
            Token breakdown and prompt cache telemetry appear here once you draft or run a turn.
          </p>
        )}

        {!preview && usage?.cachedTokens != null && (
          <div className="context-cache-card" aria-label="Prompt cache usage">
            {fmt(usage.cachedTokens)} input tokens reused
            {usage.cacheHitRate != null ? ` (${Math.round(usage.cacheHitRate * 100)}% cache hit)` : ''}
            {usage.cacheWriteTokens != null && usage.cacheWriteTokens > 0
              ? ` · ${fmt(usage.cacheWriteTokens)} written to cache`
              : ''}
            {usage.promptMs != null ? ` · ${(usage.promptMs / 1000).toFixed(2)}s prompt processing` : ''}
          </div>
        )}

        {onCompact && conversationId !== 'new' && (
          <div className="context-popover-footer">
            <button
              type="button"
              className="context-compact"
              disabled={busy || compacting}
              onClick={onCompact}
              title="Archive older conversation history into a checkpoint artifact"
            >
              <Minimize2 size={13} aria-hidden="true" />
              <span>{compacting ? 'Compacting…' : 'Compact history'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
