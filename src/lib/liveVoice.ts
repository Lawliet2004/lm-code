import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type Phase = 'Ready' | 'Connecting' | 'Listening' | 'Thinking' | 'Speaking' | 'Muted' | 'Error';
export type VoiceOptions = { selected: string; voices: { voice: string; name: string }[] };
export type Line = { role: 'user' | 'assistant'; text: string; done: boolean };
type AudioChunk = { data: string; sampleRate: number; numChannels: number };
export type VoiceApproval = { key: string; kind: string; details: Record<string, unknown> };
export type WorkState = { active: boolean; label: string };
type VoiceEvent = {
  sessionId: string;
  method: string;
  params: {
    id?: string;
    level?: number;
    key?: string;
    details?: Record<string, unknown>;
    kind?: string;
    active?: boolean;
    label?: string;
    done?: boolean;
    role?: Line['role'];
    delta?: string;
    text?: string;
    audio?: AudioChunk;
    message?: string;
    sdp?: string;
    reason?: string;
  };
};

export function transcript(lines: Line[], next: Line): Line[] {
  const index = lines.findIndex((line) => !line.done && line.role === next.role);
  if (index < 0) return [...lines, next];
  return lines.map((line, i) =>
    i !== index ? line : next.done ? next : { ...next, text: line.text + next.text },
  );
}

export function pcm16(samples: Float32Array) {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, i) =>
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true),
  );
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
}

function meter(node: AnalyserNode) {
  node.fftSize = 1024;
  const data = new Float32Array(node.fftSize);
  return () => {
    node.getFloatTimeDomainData(data);
    let sum = 0;
    for (const sample of data) sum += sample * sample;
    return Math.min(1, Math.sqrt(sum / data.length) * 8);
  };
}

type CallUI = {
  phase: (value: Phase) => void;
  level: (value: number) => void;
  line: (line: Line) => void;
  error: (message: string) => void;
  closed: () => void;
  terminal: (id: string) => void;
  approval: (request: VoiceApproval) => void;
  work: (status: WorkState) => void;
  reply: (text: string, done: boolean) => void;
};

// Each transport attempt owns a unique ID. Late SDP, PCM and close events from
// a failed WebRTC negotiation must never reach its replacement.
function isTransportError(error: unknown): boolean {
  const text = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (
    /project folder|sign in|api key|disabled|offline|another voice call|conversation no longer|permission|denied|not installed|choose a chatgpt|account|unauthorized|forbidden|401|403|invalid.*key|quota/.test(
      text,
    )
  ) {
    return false;
  }
  return true;
}

export class LiveCall {
  private id = '';
  private mic?: MediaStream;
  private context?: AudioContext;
  private peer?: RTCPeerConnection;
  private output?: AnalyserNode;
  private capture?: AudioNode;
  private remote?: HTMLAudioElement;
  private unlisten?: () => void;
  private sources = new Set<AudioBufferSourceNode>();
  private cursor = 0;
  private timer = 0;
  private frame = 0;
  private ready = false;
  private nativeRtc = false;
  private micLevel = 0;
  private transportError = '';
  private muted = false;
  private ended = false;
  private thinkingUntil = 0;
  private speakingUntil = 0;
  private conversation = '';
  private phase: Phase = 'Connecting';
  private starting?: Promise<void>;
  private stopping?: Promise<void>;

  constructor(
    private instanceId: string | null,
    private ui: CallUI,
    private nativeCli = false,
    private planMode = false,
    private systemMic = false,
  ) {}

  async start(conversation: () => Promise<string>) {
    try {
      if (!this.nativeCli) await this.media();
      if (this.ended) return;
      this.conversation = await conversation();
      if (this.ended) return;
      const off = await listen<VoiceEvent>('live-voice', ({ payload }) => {
        if (!this.ended && payload.sessionId === this.id) this.receive(payload);
      });
      if (this.ended) {
        off();
        return;
      }
      this.unlisten = off;
      await this.attempt(
        Boolean(!this.systemMic && !this.nativeCli && this.instanceId && typeof RTCPeerConnection !== 'undefined'),
      );
    } catch (error) {
      this.fail(error);
    }
  }

  private async media() {
    const context = (this.context = new AudioContext());
    await context.resume();
    if (this.ended) return;
    let inputLevel = () => this.micLevel;
    if (!this.systemMic) {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error(
          'Microphone capture is unavailable in this webview. Select the system microphone if available.',
        );
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.ended) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      this.mic = mic;
      for (const track of mic.getAudioTracks()) track.onended = () => this.fail('Microphone disconnected.');
      const input = context.createMediaStreamSource(mic);
      const analyser = context.createAnalyser();
      input.connect(analyser);
      inputLevel = meter(analyser);
    }
    this.output = context.createAnalyser();
    this.output.connect(context.destination);
    const outputLevel = meter(this.output);
    const tick = (now: number) => {
      if (this.ended) return;
      const voice = this.muted ? 0 : inputLevel();
      const sound = outputLevel();
      if (sound > 0.025) {
        this.speakingUntil = now + 240;
        this.thinkingUntil = 0;
      }
      const phase = !this.ready
        ? 'Connecting'
        : this.muted
          ? 'Muted'
          : now < this.speakingUntil
            ? 'Speaking'
            : now < this.thinkingUntil && voice < 0.12
              ? 'Thinking'
              : 'Listening';
      if (phase !== this.phase) {
        this.phase = phase;
        this.ui.phase(phase);
      }
      this.ui.level(Math.max(voice, sound));
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private async attempt(rtc: boolean, websocket = false) {
    this.nativeRtc = !!this.instanceId && !this.nativeCli && !rtc && !websocket;
    if (this.ended) return;
    const sessionId = (this.id = crypto.randomUUID());
    this.timer = window.setTimeout(
      () => this.rejectAttempt(sessionId, 'Voice connection timed out.'),
      rtc ? 15000 : 30000,
    );
    try {
      let sdp: string | undefined;
      if (rtc) {
        const peer = (this.peer = new RTCPeerConnection());
        peer.createDataChannel('oai-events');
        for (const track of this.mic!.getAudioTracks()) peer.addTrack(track, this.mic!);
        peer.ontrack = ({ track }) => {
          if (this.peer !== peer) return;
          const stream = new MediaStream([track]);
          // Chromium needs a media element to pull remote WebRTC audio. Only
          // the Web Audio path is audible, so playback is never doubled.
          const remote = (this.remote = new Audio());
          remote.muted = true;
          remote.srcObject = stream;
          void remote.play().catch(() => {});
          this.context!.createMediaStreamSource(stream).connect(this.output!);
        };
        peer.onconnectionstatechange = () => {
          if (this.peer !== peer) return;
          if (peer.connectionState === 'connected') this.connected();
          if (['failed', 'disconnected', 'closed'].includes(peer.connectionState))
            this.rejectAttempt(sessionId, 'WebRTC disconnected.');
        };
        await peer.setLocalDescription(await peer.createOffer());
        sdp = peer.localDescription?.sdp;
        if (!sdp) throw Error('No WebRTC offer.');
      }
      if (sessionId !== this.id || this.ended) return;
      this.starting = invoke<void>('live_voice_start', {
        sessionId,
        conversationId: this.conversation,
        instanceId: this.instanceId,
        sdp,
        planMode: this.planMode,
        nativeRtc: this.nativeRtc,
        systemMic: this.systemMic,
      });
      await this.starting;
    } catch (error) {
      if (rtc && !this.peer && this.id === sessionId) {
        clearTimeout(this.timer);
        await this.attempt(false);
      } else this.rejectAttempt(sessionId, error);
    }
  }

  private rejectAttempt(sessionId: string, error: unknown) {
    if (this.ended || sessionId !== this.id) return;
    const message = error instanceof Error ? error.message : String(error);
    if (this.ready || this.systemMic || (!this.peer && !this.nativeRtc) || !isTransportError(error)) {
      const combined =
        this.transportError && this.transportError !== message
          ? `${this.transportError} WebSocket fallback: ${message}`
          : message;
      this.fail(combined);
      return;
    }
    const websocket = this.nativeRtc;
    if (websocket) this.transportError = message;
    void this.disconnect()
      .then(() => this.attempt(false, websocket))
      .catch((e) => this.fail(e));
  }

  private connected() {
    if (this.ready) return;
    clearTimeout(this.timer);
    this.ready = true;
    if (this.peer || this.systemMic) return;
    // A separate capture context lets Web Audio resample continuously, including
    // 44.1 kHz devices, without rounding each microphone packet independently.
    void this.startCapture().catch((e) => this.fail(e));
  }

  private captureContext?: AudioContext;
  private async startCapture() {
    const rate = this.instanceId ? 24000 : 16000;
    const context = (this.captureContext = new AudioContext({ sampleRate: rate }));
    await context.resume();
    if (this.ended) return;
    let pending = Promise.resolve();
    let backlog = 0;
    const send = (samples: Float32Array) => {
      if (this.muted || this.ended) return;
      const data = pcm16(samples);
      if (++backlog > 16) {
        this.fail('Voice connection stalled.');
        return;
      }
      pending = pending
        .then(async () => {
          if (!this.ended && !this.muted) await invoke('live_voice_audio', { sessionId: this.id, data });
        })
        .catch((e) => this.fail(e))
        .finally(() => {
          backlog--;
        });
    };
    if (context.audioWorklet) {
      try {
        await context.audioWorklet.addModule('/live-voice-capture.js');
        if (this.ended) return;
        const worklet = new AudioWorkletNode(context, 'live-voice-capture', {
          channelCount: 1,
          channelCountMode: 'explicit',
        });
        worklet.port.onmessage = (event) => send(event.data);
        this.capture = worklet;
      } catch {
        // Some system webviews expose AudioWorklet but reject custom-scheme modules.
      }
    }
    if (this.ended) return;
    if (!this.capture) {
      const node = context.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = (event) => send(event.inputBuffer.getChannelData(0));
      this.capture = node;
    }
    context.createMediaStreamSource(this.mic!).connect(this.capture);
    this.capture.connect(context.destination);
  }

  private receive({ sessionId, method, params: p }: VoiceEvent) {
    switch (method) {
      case 'voice/level':
        this.micLevel = p.level ?? 0;
        break;
      case 'voice/terminal':
        if (p.id) {
          this.ready = true;
          clearTimeout(this.timer);
          this.ui.terminal(p.id);
        }
        break;
      case 'voice/approval':
        if (p.key && p.details && p.kind) this.ui.approval({ key: p.key, kind: p.kind, details: p.details });
        break;
      case 'voice/work':
        this.ui.work({ active: !!p.active, label: p.label ?? '' });
        break;
      case 'voice/reply':
        this.ui.reply(p.text ?? p.delta ?? '', !!p.done);
        break;
      case 'thread/realtime/started':
        if (!this.peer) this.connected();
        break;
      case 'thread/realtime/sdp':
        if (p.sdp)
          void this.peer
            ?.setRemoteDescription({ type: 'answer', sdp: p.sdp })
            .catch((e) => this.rejectAttempt(sessionId, e));
        break;
      case 'thread/realtime/error':
        this.rejectAttempt(sessionId, p.message || 'Voice call failed.');
        break;
      case 'thread/realtime/closed':
        if (!this.ready) this.rejectAttempt(sessionId, p.reason || 'Voice connection closed.');
        else {
          void this.stop();
          this.ui.closed();
        }
        break;
      case 'thread/realtime/interrupted':
        this.interrupt();
        break;
      case 'thread/realtime/outputAudio/delta':
        if (!this.peer && p.audio)
          try {
            this.play(p.audio);
          } catch (e) {
            this.fail(e);
          }
        break;
      case 'thread/realtime/transcript/delta':
      case 'thread/realtime/transcript/done': {
        if (!p.role) return;
        const done = method.endsWith('/done');
        if (p.role === 'user') {
          if (!done && this.instanceId) this.interrupt();
          if (done) this.thinkingUntil = performance.now() + 10000;
        }
        this.ui.line({ role: p.role, done, text: (done ? p.text : p.delta) ?? '' });
        break;
      }
    }
  }

  private play({ data, sampleRate, numChannels }: AudioChunk) {
    const ctx = this.context!;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const buffer = ctx.createBuffer(numChannels, bytes.length / (2 * numChannels), sampleRate);
    for (let c = 0; c < numChannels; c++) {
      const floats = buffer.getChannelData(c);
      for (let i = 0; i < floats.length; i++) floats[i] = view.getInt16((i * numChannels + c) * 2, true) / 32768;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output!);
    source.onended = () => this.sources.delete(source);
    this.sources.add(source);
    this.cursor = Math.max(ctx.currentTime, this.cursor);
    source.start(this.cursor);
    this.cursor += buffer.duration;
  }

  private interrupt() {
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.cursor = this.speakingUntil = 0;
  }

  mute(value: boolean) {
    this.muted = value;
    if (this.systemMic)
      void invoke('live_voice_control', { sessionId: this.id, muted: value }).catch((e) => this.fail(e));
    this.mic?.getAudioTracks().forEach((t) => {
      t.enabled = !value;
    });
  }
  async control(approval?: string, allow?: boolean) {
    if (!approval) this.interrupt();
    await invoke('live_voice_control', { sessionId: this.id, approval, allow });
  }
  async text(text: string) {
    this.interrupt();
    await invoke('live_voice_text', { sessionId: this.id, text });
    this.thinkingUntil = performance.now() + 10000;
  }

  private fail(error: unknown) {
    if (this.ended) return;
    void this.stop();
    this.ui.error(error instanceof Error ? error.message : String(error));
  }

  private async disconnect() {
    clearTimeout(this.timer);
    const sessionId = this.id;
    this.id = '';
    const peer = this.peer;
    this.peer = undefined;
    peer?.close();
    if (this.remote) {
      this.remote.srcObject = null;
      this.remote = undefined;
    }
    if (sessionId && this.starting) {
      await this.starting.catch(() => {});
      await invoke('live_voice_stop', { sessionId });
    }
  }

  stop() {
    if (this.stopping) return this.stopping;
    this.ended = true;
    cancelAnimationFrame(this.frame);
    this.unlisten?.();
    this.mic?.getTracks().forEach((t) => t.stop());
    this.interrupt();
    this.capture?.disconnect();
    void this.captureContext?.close();
    void this.context?.close();
    this.stopping = this.disconnect().catch((e) => this.ui.error(String(e)));
    return this.stopping;
  }
}
