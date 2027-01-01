import { terminalInput } from '../lib/terminalInput';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { AudioLines, Captions, Mic, MicOff, PhoneOff, Square, TerminalSquare, X } from 'lucide-react';
import {
  LiveCall,
  transcript,
  type Line,
  type Phase,
  type VoiceOptions,
  type WorkState,
  type VoiceApproval,
} from '../lib/liveVoice';
import type { HarnessDetectionStatus } from '../lib/types';
import './LiveVoice.css';
import { OptionSelect } from './ui/OptionSelect';

const AgentConsole = lazy(() => import('./TerminalPanel').then((m) => ({ default: m.TerminalPanel })));

type Props = {
  accounts: HarnessDetectionStatus[];
  active: string;
  projectId?: string | null;
  planMode?: boolean;
  sendRef?: { current: ((text: string) => Promise<void>) | null };
  conversation: (account: string | null) => Promise<string>;
  refresh: () => void;
  close: () => void;
};

export function LiveVoice({
  accounts,
  active,
  projectId,
  planMode,
  sendRef,
  conversation,
  refresh,
  close,
}: Props) {
  const agents = accounts.filter(
    (a) => ['codex', 'antigravity'].includes(a.driver ?? a.id) && a.enabled && a.connected,
  );
  const [instanceId, setInstance] = useState<string | null>(
    agents.find((a) => a.id === active)?.id ?? agents[0]?.id ?? null,
  );
  const userPickedInstance = useRef(false);
  useEffect(() => {
    if (userPickedInstance.current) return;
    if (instanceId && agents.some((a) => a.id === instanceId)) return;
    const preferred = agents.find((a) => a.id === active)?.id ?? agents[0]?.id ?? null;
    if (preferred && preferred !== instanceId) setInstance(preferred);
  }, [accounts, active, instanceId]);
  const account = accounts.find((a) => a.id === instanceId);
  const cli = (account?.driver ?? instanceId) === 'antigravity';
  const canUsePipeWire = Boolean(!cli && instanceId && /Linux/.test(navigator.userAgent));
  const [systemMic, setSystemMic] = useState(false);
  const [options, setOptions] = useState<VoiceOptions>();
  const [voice, setVoice] = useState('');
  const [phase, setPhase] = useState<Phase>('Ready');
  const [error, setError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [terminal, setTerminal] = useState('');
  const [work, setWork] = useState<WorkState>();
  const [reply, setReply] = useState('');
  const [approvals, setApprovals] = useState<VoiceApproval[]>([]);
  const [seconds, setSeconds] = useState(0);
  const closing = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const orb = useRef<HTMLSpanElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLSpanElement>(null);
  const call = useRef<LiveCall | null>(null);
  const running = phase !== 'Ready' && phase !== 'Error';
  const latest = lines[lines.length - 1];
  const pending = approvals[0];
  const preview = reply || (!latest?.done && latest?.text) || work?.label || latest?.text;
  const elapsed = [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
  const report = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  useEffect(() => {
    const stop = () => {
      void call.current?.stop();
    };
    const disconnect = listen('live-voice-disconnect', () => {
      closing.current = true;
      stop();
      close();
    });
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
      void disconnect.then((off) => off());
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (!sendRef || !running) return;
    sendRef.current = async (content) => {
      try {
        if (
          content.startsWith('{"kind":"lmcode-attachments-v1"') ||
          content.includes('Attached files (reference data;')
        )
          throw Error('End the voice call before sending attachments.');
        if (cli) throw Error('Type in the Antigravity console during a voice call.');
        if (phase === 'Connecting' || !call.current) throw Error('Wait for voice to connect.');
        await call.current.text(content);
      } catch (e) {
        report(e);
        throw e;
      }
    };
    return () => {
      sendRef.current = null;
    };
  }, [sendRef, running, cli, phase]);
  useEffect(() => {
    let cancelled = false;
    setOptions(undefined);
    setError('');
    setPhase('Ready');
    invoke<VoiceOptions>('live_voice_options', { instanceId, projectId })
      .then((result) => {
        if (!cancelled) {
          setOptions(result);
          setVoice(result.selected);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          report(e);
          setPhase('Error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [instanceId, projectId, retry]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
    if (caption.current) caption.current.scrollLeft = caption.current.scrollWidth;
  }, [lines, drawer, preview]);

  async function reset() {
    setBusy(true);
    const previous = call.current;
    call.current = null;
    setTerminal('');
    setApprovals([]);
    setWork(undefined);
    setReply('');
    await previous?.stop();
    if (previous) refresh();
    setMuted(false);
    setPhase('Ready');
    setError('');
    setBusy(false);
    orb.current?.style.removeProperty('--energy');
    setLines((old) => old.map((line) => ({ ...line, done: true })));
  }
  async function start() {
    if (!options) {
      setRetry((n) => n + 1);
      return;
    }
    setBusy(true);
    setError('');
    setSeconds(0);
    try {
      await call.current?.stop();
      if (voice !== options.selected) {
        await invoke('live_voice_save', { instanceId, projectId, voice });
        setOptions({ ...options, selected: voice });
      }
      if (!panel.current || closing.current) return;
      setPhase('Connecting');
      setMuted(false);
      setApprovals([]);
      setWork(undefined);
      setReply('');
      const session: LiveCall = new LiveCall(
        instanceId,
        {
          phase: setPhase,
          level: (value) => orb.current?.style.setProperty('--energy', value.toFixed(3)),
          line: (line) => {
            setLines((old) => transcript(old, line));
            if (line.done) refresh();
          },
          work: (status) => {
            setWork(status);
            if (!status.active) {
              setApprovals([]);
              setReply('');
              refresh();
            }
          },
          approval: (request) => setApprovals((old) => [...old, request]),
          reply: (text, done) => {
            setReply((old) => (done ? '' : (old + text).slice(-4000)));
            if (done) refresh();
          },
          terminal: (id) => {
            setTerminal(id);
            setDrawer(true);
          },
          error: (message) => {
            if (call.current === session) {
              setError(message);
              setPhase('Error');
              setTerminal('');
              setApprovals([]);
              refresh();
            }
          },
          closed: () => {
            if (call.current === session) void reset();
          },
        },
        cli,
        planMode,
        canUsePipeWire && systemMic,
      );
      call.current = session;
      void session.start(() => conversation(instanceId));
    } catch (e) {
      report(e);
      setPhase('Error');
    } finally {
      setBusy(false);
    }
  }
  function end() {
    closing.current = true;
    void reset().then(close);
  }
  async function decide(allow: boolean) {
    try {
      await call.current?.control(pending.key, allow);
      setApprovals((old) => old.filter((a) => a.key !== pending.key));
    } catch (e) {
      report(e);
    }
  }
  function key(data: string) {
    void terminalInput(terminal, data).catch(report);
  }
  return (
    <section
      ref={panel}
      className="live-voice"
      data-phase={phase}
      aria-label="Live voice"
      onKeyDown={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
    >
      {terminal && (
        <div className="live-console" hidden={!drawer}>
          <Suspense fallback={<p>Opening Antigravity…</p>}>
            <AgentConsole tabKey={terminal} agentId={terminal} />
          </Suspense>
        </div>
      )}
      {drawer && !cli && (
        <div ref={log} className="live-log" role="log" aria-label="Live transcript">
          {!lines.length && !reply && <p>Your live captions will appear here.</p>}
          {lines.map((line, i) => (
            <p key={i}>
              <b>{line.role === 'user' ? 'You' : 'Assistant'}</b>
              {line.text}
            </p>
          ))}
          {reply && (
            <p>
              <b>Agent</b>
              {reply}
            </p>
          )}
        </div>
      )}
      {pending && (
        <div className="live-approval">
          <strong>
            Allow{' '}
            {pending.kind === 'commandExecution'
              ? 'this command'
              : pending.kind === 'fileChange'
                ? 'these file changes'
                : 'these permissions'}
            ?
          </strong>
          <pre>{JSON.stringify(pending.details, null, 2)}</pre>
          <button onClick={() => void decide(false)}>Decline</button>
          <button className="live-primary" onClick={() => void decide(true)}>
            Allow once
          </button>
        </div>
      )}
      <div className="live-strip">
        <span ref={orb} className="live-orb" aria-hidden="true" />
        {!running ? (
          <>
            <strong>Live voice</strong>
            <OptionSelect
              label="Voice connector"
              disabled={busy}
              value={instanceId ?? ''}
              onChange={(e) => {
                userPickedInstance.current = true;
                const id = e;
                void reset().then(() => setInstance(id || null));
              }}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              <option value="">Gemini Live</option>
            </OptionSelect>
            {!cli && (
              <OptionSelect
                label="Voice"
                disabled={busy || !options?.voices.length}
                value={voice}
                onChange={(e) => setVoice(e)}
              >
                {!options?.voices.length && <option>Default voice</option>}
                {options?.voices.map((v) => (
                  <option key={v.voice} value={v.voice}>
                    {v.name}
                  </option>
                ))}
              </OptionSelect>
            )}
            <button className="live-primary" disabled={busy || (!options && !error)} onClick={() => void start()}>
              <AudioLines size={15} />
              {error ? 'Try again' : options ? (cli ? 'Open voice' : 'Start call') : 'Loading…'}
            </button>
            <button aria-label="Close live voice" onClick={end}>
              <X size={16} />
            </button>
          </>
        ) : (
          <>
            <strong role="status">{terminal ? 'Antigravity' : phase}</strong>
            {!cli && phase !== 'Connecting' && <time>{elapsed}</time>}
            <span ref={caption} className="live-caption" title={preview || ''}>
              {terminal
                ? 'F6 to start or mute · Esc to hang up'
                : drawer
                  ? ''
                  : preview || account?.name || 'Gemini Live'}
            </span>
            {terminal ? (
              <button
                className="live-primary"
                onClick={() => key('\x1b[17~')}
                aria-label="Start or toggle Antigravity microphone"
              >
                <Mic size={15} /> F6
              </button>
            ) : (
              !cli && (
                <>
                  {work?.active && (
                    <button
                      title="Interrupt coding"
                      aria-label="Interrupt coding"
                      onClick={() => void call.current?.control().catch(report)}
                    >
                      <Square size={14} fill="currentColor" />
                    </button>
                  )}
                  <button
                    aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
                    aria-pressed={muted}
                    disabled={phase === 'Connecting'}
                    onClick={() => {
                      call.current?.mute(!muted);
                      setMuted(!muted);
                    }}
                  >
                    {muted ? <MicOff size={17} /> : <Mic size={17} />}
                  </button>
                </>
              )
            )}
            {(!cli || terminal) && (
              <button
                aria-label={terminal ? 'Antigravity console' : 'Transcript'}
                aria-expanded={drawer}
                onClick={() => setDrawer(!drawer)}
              >
                {terminal ? <TerminalSquare size={17} /> : <Captions size={18} />}
              </button>
            )}
            <button className="live-end" aria-label="End call" title="End call" onClick={end} disabled={busy}>
              <PhoneOff size={16} />
            </button>
          </>
        )}
      </div>
      {!running && canUsePipeWire && (
        <label className="live-mic-option">
          <input
            type="checkbox"
            checked={systemMic}
            disabled={busy}
            onChange={(e) => setSystemMic(e.target.checked)}
          />
          Use system microphone (PipeWire)
        </label>
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        !running &&
        options && (
          <p>
            {instanceId && instanceId !== active
              ? 'Starting voice switches this thread to ' + account?.name + '. '
              : ''}
            {cli
              ? 'Use F6 inside the console to start voice with this account.'
              : instanceId
                ? 'Talk to your coding agent in this project.'
                : 'Gemini Live uses your API key and has no project tools.'}
          </p>
        )
      )}
    </section>
  );
}
