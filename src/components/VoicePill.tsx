import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, X } from 'lucide-react';
import { api } from '../lib/api';
import { prefersReducedMotion } from '../lib/appearance';
import type {
  VoiceAction,
  VoiceAgentPhase,
  VoicePillConfig,
  VoiceStateSnapshot,
} from '../lib/types';
import './VoicePill.css';

const BAR_WEIGHTS = [0.28, 0.56, 0.86, 1, 0.78, 0.96, 0.68, 0.44, 0.24];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function buildWavePath(amplitude: number, phase: number, freq: number, offset = 0): string {
  const maxAmp = amplitude <= 0.01 ? 0 : 1.8 + 9.4 * amplitude;
  let d = '';
  const steps = 32;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const env = Math.pow(Math.sin(Math.PI * t), 1.15);
    const x = t * 120;
    const y = 14 + Math.sin(phase + t * Math.PI * 2 * freq + offset) * maxAmp * env;
    d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
  }
  return d;
}

export interface PillVisualProps {
  phase: VoiceAgentPhase;
  action: VoiceAction | null;
  handsFree: boolean;
  audioLevel: number;
  liveTranscript: string;
  statusLabel: string;
  detail: string;
  pill: VoicePillConfig;
  preview?: boolean;
  onStop?: () => void;
  onCancel?: () => void;
}

export function PillVisual({
  phase,
  action,
  handsFree,
  audioLevel,
  liveTranscript,
  statusLabel,
  detail,
  pill,
  preview = false,
  onStop,
  onCancel,
}: PillVisualProps) {
  const listening = phase === 'listening';
  const processing = phase === 'transcribing';
  const active = listening || processing;
  const style = pill.style ?? (pill.liveTranscript ? 'transcript' : 'standard');
  // Small pill keeps only the waveform while recording; the label stays for screen readers.
  const minimal = style === 'minimal';
  const waveOnly = minimal && active;
  const showTranscript = style === 'transcript' && active;
  const trimmedTranscript = liveTranscript.trim();
  const hasTranscriptText = trimmedTranscript.length > 0;

  const barsRef = useRef<HTMLSpanElement>(null);
  const dotsRef = useRef<HTMLSpanElement>(null);
  const ribbonMainRef = useRef<SVGPathElement>(null);
  const ribbonEchoRef = useRef<SVGPathElement>(null);
  const inkMainRef = useRef<SVGPathElement>(null);
  const inkGlowRef = useRef<SVGPathElement>(null);
  const transcriptRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (showTranscript && transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [showTranscript, trimmedTranscript]);

  const animRef = useRef({
    phase: 1.5,
    amp: 0,
    barHeights: BAR_WEIGHTS.map(() => 3.5),
    lastTime: 0,
  });

  const liveLevelRef = useRef(audioLevel);
  liveLevelRef.current = audioLevel;

  useEffect(() => {
    // Use the shared motion helper so both OS reduced motion and in-app
    // data-motion="reduced" stop live waveforms consistently.
    const reduced = prefersReducedMotion();

    let rafId = 0;

    const paint = (now: number) => {
      const st = animRef.current;
      const dt = st.lastTime ? Math.min(0.05, (now - st.lastTime) / 1000) : 0.016;
      st.lastTime = now;
      if (!reduced && active) {
        st.phase += dt * (processing ? 3.2 : 5.4);
      }

      const raw = Number.isFinite(liveLevelRef.current) ? liveLevelRef.current : 0;
      const synthetic = preview && listening ? 0.28 + 0.16 * Math.sin(st.phase * 0.9) : raw;
      const targetAmp = listening
        ? clamp(0.14 + synthetic * 3.2, 0.14, 1)
        : processing
          ? 0.34
          : 0;
      const alpha = reduced || !active ? 1 : 1 - Math.exp(-dt * (processing ? 8 : 16));
      st.amp += (targetAmp - st.amp) * alpha;

      const p = reduced ? 1.4 : st.phase;
      const maxH = minimal
        ? pill.size === 'large'
          ? 20
          : pill.size === 'regular'
            ? 16
            : 13
        : pill.size === 'large'
          ? 26
          : pill.size === 'regular'
            ? 21
            : 16;

      if (pill.waveform === 'bars' && barsRef.current) {
        const nodes = barsRef.current.children;
        const invMaxH = 1 / maxH;
        for (let i = 0; i < nodes.length; i += 1) {
          const el = nodes[i] as HTMLElement;
          const w = BAR_WEIGHTS[i] ?? 0.5;
          let h = 3.5;
          let opacity = 0.88;
          if (listening) {
            const flutter = reduced ? 1 : 0.72 + 0.28 * Math.sin(p * 1.9 + i * 0.78);
            h = 3.5 + (maxH - 3.5) * w * st.amp * flutter;
            opacity = 0.72 + 0.28 * st.amp;
          } else if (processing) {
            const wave = reduced ? 0.55 : 0.5 + 0.5 * Math.sin(p * 1.35 - i * 0.65);
            h = 3.5 + (maxH - 3.5) * 0.65 * (0.4 + 0.6 * w) * (0.22 + 0.78 * wave * wave);
            opacity = 0.55 + 0.45 * wave;
          }
          st.barHeights[i] += (h - st.barHeights[i]) * (reduced ? 1 : 0.35);
          const scaleY = clamp(st.barHeights[i] * invMaxH, 0.12, 1);
          el.style.transform = `scaleY(${scaleY.toFixed(3)})`;
          el.style.opacity = opacity.toFixed(2);
        }
      } else if (pill.waveform === 'dots' && dotsRef.current) {
        const nodes = dotsRef.current.children;
        for (let i = 0; i < nodes.length; i += 1) {
          const el = nodes[i] as HTMLElement;
          const wave = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(p * 1.8 - i * 0.65);
          const scale = active ? 0.65 + (listening ? st.amp : 0.48) * 0.9 * wave : 0.6;
          const dy = active ? -Math.sin(p * 1.8 - i * 0.65) * (listening ? 4.5 * st.amp : 2.5) : 0;
          el.style.transform = `translateY(${dy.toFixed(1)}px) scale(${scale.toFixed(2)})`;
          el.style.opacity = (0.45 + 0.55 * wave).toFixed(2);
        }
      } else if (pill.waveform === 'ribbon' && ribbonMainRef.current && ribbonEchoRef.current) {
        ribbonMainRef.current.setAttribute('d', buildWavePath(st.amp, p * 1.4, 2.2));
        ribbonEchoRef.current.setAttribute('d', buildWavePath(st.amp * 0.7, p * 1.1, 1.8, 1.1));
      } else if (pill.waveform === 'ink' && inkMainRef.current && inkGlowRef.current) {
        const path = buildWavePath(st.amp, p * 1.3, 1.9);
        inkMainRef.current.setAttribute('d', path);
        inkGlowRef.current.setAttribute('d', path);
      }

      if (active && !reduced) {
        rafId = window.requestAnimationFrame(paint);
      }
    };

    rafId = window.requestAnimationFrame(paint);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, listening, processing, minimal, pill.waveform, pill.size, preview]);

  const primaryText =
    phase === 'sent'
      ? detail || 'Sent to agent'
      : phase === 'error'
        ? detail || 'Voice Agent error'
        : phase === 'transcribing'
          ? 'Transcribing…'
          : statusLabel || (action === 'followUp' ? 'Follow-up' : 'Listening');

  return (
    <div
      className="voice-pill-hud"
      role="status"
      aria-live="polite"
      data-phase={phase}
      data-action={action ?? 'newTask'}
      data-hands-free={handsFree ? 'true' : 'false'}
      data-surface={pill.surface}
      data-style={style}
      data-size={pill.size}
      data-expanded={showTranscript ? 'true' : 'false'}
    >
      <div className="voice-pill-row">
        {waveOnly ? (
          <>
            <span className="sr-only">
              {primaryText}
              {handsFree && listening ? ' · Hands-free' : ''}
            </span>
            {(handsFree || action === 'followUp') && (
              <span className="voice-pill-dot voice-pill-mode-dot" aria-hidden="true" />
            )}
          </>
        ) : (
        <div className="voice-pill-badge">
          {phase === 'sent' ? (
            <span className="voice-pill-icon" aria-hidden="true">
              <Check size={14} />
            </span>
          ) : phase === 'error' ? (
            <span className="voice-pill-icon" aria-hidden="true">
              <AlertCircle size={14} />
            </span>
          ) : (
            <span className="voice-pill-dot" aria-hidden="true" />
          )}
          <span className="voice-pill-label" title={primaryText}>
            {primaryText}
          </span>
          {handsFree && listening && <span className="voice-pill-hf-tag">Hands-free</span>}
        </div>
        )}

        {active && (
          <button
            type="button"
            className={`voice-pill-motion${handsFree && onStop ? ' clickable' : ''}`}
            onClick={() => {
              if (handsFree && onStop) onStop();
            }}
            title={handsFree ? 'Click to finish and send' : 'Recording audio'}
            aria-label={handsFree ? 'Finish and send voice prompt' : 'Voice level waveform'}
          >
            {pill.waveform === 'bars' && (
              <span className="vp-bars" ref={barsRef} aria-hidden="true">
                {BAR_WEIGHTS.map((_, i) => (
                  <i key={i} style={{ height: '4px' }} />
                ))}
              </span>
            )}
            {pill.waveform === 'dots' && (
              <span className="vp-dots" ref={dotsRef} aria-hidden="true">
                {BAR_WEIGHTS.map((_, i) => (
                  <i key={i} />
                ))}
              </span>
            )}
            {pill.waveform === 'ribbon' && (
              <svg className="vp-svg" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
                <path
                  ref={ribbonEchoRef}
                  d="M0 14 L120 14"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.28"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <path
                  ref={ribbonMainRef}
                  d="M0 14 L120 14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            )}
            {pill.waveform === 'ink' && (
              <svg className="vp-svg" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
                <path
                  ref={inkGlowRef}
                  d="M0 14 L120 14"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.24"
                  strokeWidth="3.4"
                  strokeLinecap="round"
                />
                <path
                  ref={inkMainRef}
                  d="M0 14 L120 14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>
        )}

        {active && onCancel && (
          <button
            type="button"
            className="voice-pill-close"
            onClick={onCancel}
            title="Cancel voice recording"
            aria-label="Cancel voice recording"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {showTranscript && (
        <p
          ref={transcriptRef}
          className={`voice-pill-transcript${hasTranscriptText ? '' : ' placeholder'}`}
        >
          {hasTranscriptText
            ? trimmedTranscript
            : processing
              ? 'Transcribing…'
              : 'Listening…'}
        </p>
      )}
    </div>
  );
}

const DEFAULT_STATE: VoiceStateSnapshot = {
  phase: 'idle',
  action: null,
  handsFree: false,
  provisional: false,
  audioLevel: 0,
  liveTranscript: '',
  statusLabel: 'Listening',
  detail: '',
  error: null,
  lastConversationId: null,
  lastConversationTitle: null,
  queuedFollowups: 0,
  shortcutBackend: '',
  shortcutCanHold: false,
  shortcutNewError: null,
  shortcutFollowupError: null,
  pill: {
    position: 'bottom',
    style: 'standard',
    size: 'regular',
    surface: 'charcoal',
    waveform: 'bars',
    liveTranscript: false,
  },
  updatedAt: 0,
};

/** Standalone root mounted inside the dedicated `"voice-pill"` Tauri overlay window. */
export function VoicePillWindow() {
  const [snapshot, setSnapshot] = useState<VoiceStateSnapshot>(DEFAULT_STATE);

  useEffect(() => {
    document.documentElement.classList.add('voice-pill-window');
    let disposed = false;
    let unlisten: (() => void) | undefined;

    // On a cold first press the recording can change phase while the window
    // loads. Subscribe before reading state, and never replace a newer event.
    void (async () => {
      let received = 0;
      const stop = await api.onVoiceState(next => {
        if (disposed) return;
        received++;
        setSnapshot(next);
      }).catch(() => undefined);
      if (disposed) { stop?.(); return; }
      unlisten = stop;
      const before = received;
      const initial = await api.voiceAgentPillReady().catch(() => undefined);
      if (!disposed && initial && received === before) setSnapshot(initial);
    })();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void api.voiceAgentPillAction('cancel').catch(() => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      disposed = true;
      document.documentElement.classList.remove('voice-pill-window');
      window.removeEventListener('keydown', onKeyDown);
      unlisten?.();
    };
  }, []);

  if (snapshot.phase === 'idle') {
    return <div className="voice-pill-root" aria-hidden="true" />;
  }

  return (
    <div className="voice-pill-root">
      <PillVisual
        phase={snapshot.phase}
        action={snapshot.action}
        handsFree={snapshot.handsFree}
        audioLevel={snapshot.audioLevel}
        liveTranscript={snapshot.liveTranscript}
        statusLabel={snapshot.statusLabel}
        detail={snapshot.detail}
        pill={snapshot.pill}
        onStop={() => {
          void api.voiceAgentPillAction('stop').catch(() => {});
        }}
        onCancel={() => {
          void api.voiceAgentPillAction('cancel').catch(() => {});
        }}
      />
    </div>
  );
}
