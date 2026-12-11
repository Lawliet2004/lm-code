import { Mic, Square, X } from 'lucide-react';
import { formatInstanceDisplayName } from '../lib/providerHub';
import type { HarnessDetectionStatus, VoiceStateSnapshot } from '../lib/types';

function phaseLabel(phase: VoiceStateSnapshot['phase']): string {
  switch (phase) {
    case 'listening':
      return 'Listening…';
    case 'transcribing':
      return 'Transcribing…';
    case 'thinking':
      return 'Working…';
    case 'speaking':
      return 'Speaking…';
    case 'error':
      return 'Voice error';
    default:
      return 'Ready';
  }
}

const BAR_WEIGHTS = [0.55, 0.9, 1.0, 0.82, 0.5];

export function VoiceOrb({
  state,
  externalHarnesses,
  onToggle,
  onStop,
}: {
  state: VoiceStateSnapshot | null;
  externalHarnesses?: HarnessDetectionStatus[];
  onToggle: () => void;
  onStop: () => void;
}) {
  if (!state || state.phase === 'idle') return null;

  const baseLevel = Math.max(0.15, Math.min(1, state.audioLevel));

  return (
    <aside className="voice-orb-hud" role="status" aria-live="polite" aria-label="Voice Agent">
      <div className="voice-orb-top">
        <div className="voice-orb-status">
          <span className={`voice-orb-dot ${state.phase}`} aria-hidden="true" />
          <strong>{phaseLabel(state.phase)}</strong>
          <span className="t3-pill">
            {formatInstanceDisplayName(state.activeHarness, externalHarnesses)}
          </span>
          {state.phase === 'listening' && (
            <span className="voice-orb-bars" aria-hidden="true">
              {BAR_WEIGHTS.map((weight, index) => (
                <span
                  key={index}
                  className="voice-orb-bar"
                  style={{ height: `${Math.round(4 + baseLevel * weight * 10)}px` }}
                />
              ))}
            </span>
          )}
        </div>

        <div className="t3-row-actions">
          {state.phase === 'listening' && (
            <button
              type="button"
              className="secondary t3-compact-btn"
              aria-label="Finish speaking"
              onClick={onToggle}
            >
              <Mic size={12} /> Done
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={state.phase === 'error' ? 'Dismiss voice status' : 'Stop voice agent'}
            onClick={onStop}
          >
            {state.phase === 'error' ? <X size={14} /> : <Square size={12} />}
          </button>
        </div>
      </div>

      {state.lastTranscript && (
        <p className="voice-orb-text">&ldquo;{state.lastTranscript}&rdquo;</p>
      )}

      {state.lastAction && !state.error && (
        <p className="voice-orb-text">{state.lastAction}</p>
      )}

      {state.error && <p className="voice-orb-error" role="alert">{state.error}</p>}
    </aside>
  );
}
