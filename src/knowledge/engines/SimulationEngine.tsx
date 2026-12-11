// Deterministic interactive simulations & educational visualizations.
// Pure React/TypeScript models—never executes model-generated code.
// Supports: tcp-congestion, sorting, binary-search, bfs, dfs, lru,
// cpu-scheduling, memory-allocation, normal-distribution, math-function, step-solution.

import { useEffect, useMemo, useState } from 'react';
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import type { SimulationArtifact } from '../artifacts/schema';
import { binarySearch, lru, sorting, traversal } from '../../genui/simulations';

function numParam(params: Record<string, unknown>, key: string, fallback: number, min: number, max: number) {
  const v = Number(params[key]);
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

function numArrayParam(params: Record<string, unknown>, key: string, fallback: number[]) {
  const raw = params[key];
  if (!Array.isArray(raw)) return fallback;
  const parsed = raw.map(Number).filter((n) => Number.isFinite(n)).slice(0, 20);
  return parsed.length ? parsed : fallback;
}

// ── TCP Congestion Control (AIMD: Slow Start, Congestion Avoidance, Loss) ───

interface TcpPoint {
  rtt: number;
  cwnd: number;
  ssthresh: number;
  phase: string;
}

function simulateTcp(initialSsthresh: number, lossRtt: number, lossKind: 'dup_ack' | 'timeout', totalRtts = 18): TcpPoint[] {
  const points: TcpPoint[] = [];
  let cwnd = 1;
  let ssthresh = initialSsthresh;
  for (let rtt = 1; rtt <= totalRtts; rtt++) {
    let phase = cwnd < ssthresh ? 'Slow Start' : 'Congestion Avoidance';
    if (rtt === lossRtt) {
      ssthresh = Math.max(2, Math.floor(cwnd / 2));
      if (lossKind === 'dup_ack') {
        cwnd = ssthresh;
        phase = 'Fast Retransmit (3 Dup ACKs)';
      } else {
        cwnd = 1;
        phase = 'Timeout (Reset to Slow Start)';
      }
    }
    points.push({ rtt, cwnd, ssthresh, phase });
    if (rtt !== lossRtt) {
      cwnd = cwnd < ssthresh ? Math.min(cwnd * 2, ssthresh) : cwnd + 1;
    }
  }
  return points;
}

// ── CPU Scheduling (FCFS / SJF / Round Robin) ───────────────────────────────

interface ProcSpec { name: string; arrival: number; burst: number }
interface GanttSlot { name: string; start: number; end: number }

function simulateCpu(
  procs: ProcSpec[],
  algo: 'fcfs' | 'sjf' | 'rr',
  quantum: number,
): { slots: GanttSlot[]; avgWait: number; avgTurnaround: number } {
  const list = procs.map((p, i) => ({ ...p, remaining: p.burst, idx: i }));
  const slots: GanttSlot[] = [];
  let time = 0;
  const finish = new Map<string, number>();

  if (algo === 'fcfs') {
    const sorted = [...list].sort((a, b) => a.arrival - b.arrival || a.idx - b.idx);
    for (const p of sorted) {
      if (time < p.arrival) time = p.arrival;
      slots.push({ name: p.name, start: time, end: time + p.burst });
      time += p.burst;
      finish.set(p.name, time);
    }
  } else if (algo === 'sjf') {
    const pending = [...list];
    while (pending.length) {
      const ready = pending.filter((p) => p.arrival <= time);
      const next = (ready.length ? ready : pending).sort(
        (a, b) => a.burst - b.burst || a.arrival - b.arrival,
      )[0];
      if (time < next.arrival) time = next.arrival;
      slots.push({ name: next.name, start: time, end: time + next.burst });
      time += next.burst;
      finish.set(next.name, time);
      pending.splice(pending.indexOf(next), 1);
    }
  } else {
    const queue = [...list].sort((a, b) => a.arrival - b.arrival);
    let guard = 0;
    while (queue.some((p) => p.remaining > 0) && guard++ < 200) {
      let progressed = false;
      for (const p of queue) {
        if (p.remaining <= 0 || p.arrival > time) continue;
        const slice = Math.min(quantum, p.remaining);
        slots.push({ name: p.name, start: time, end: time + slice });
        time += slice;
        p.remaining -= slice;
        if (p.remaining === 0) finish.set(p.name, time);
        progressed = true;
      }
      if (!progressed) {
        const nextArrival = Math.min(...queue.filter((p) => p.remaining > 0).map((p) => p.arrival));
        time = nextArrival;
      }
    }
  }

  let totalWait = 0;
  let totalTurn = 0;
  for (const p of procs) {
    const end = finish.get(p.name) ?? p.arrival + p.burst;
    const turn = end - p.arrival;
    totalTurn += turn;
    totalWait += Math.max(0, turn - p.burst);
  }
  const n = Math.max(1, procs.length);
  return {
    slots,
    avgWait: Number((totalWait / n).toFixed(2)),
    avgTurnaround: Number((totalTurn / n).toFixed(2)),
  };
}

// ── Normal Distribution PDF ─────────────────────────────────────────────────

function normalPdf(x: number, mean: number, sd: number) {
  const z = (x - mean) / sd;
  return Math.exp(-0.5 * z * z) / (sd * Math.sqrt(2 * Math.PI));
}

export interface SimulationEngineProps {
  artifact: SimulationArtifact;
}

export function SimulationEngine({ artifact }: SimulationEngineProps) {
  const { id, simKind, params } = artifact;
  const resetKey = `${id}:${simKind}:${JSON.stringify(params)}`;

  if (simKind === 'tcp-congestion') return <TcpSimulation key={resetKey} params={params} />;
  if (simKind === 'cpu-scheduling') return <CpuSimulation key={resetKey} params={params} />;
  if (simKind === 'memory-allocation') return <MemorySimulation key={resetKey} params={params} />;
  if (simKind === 'normal-distribution') return <NormalDistSimulation key={resetKey} params={params} />;
  if (simKind === 'math-function') return <MathFunctionSimulation key={resetKey} params={params} />;
  if (simKind === 'step-solution') return <StepSolutionSimulation key={resetKey} params={params} />;

  return <AlgorithmStepSimulation key={resetKey} simKind={simKind} params={params} />;
}

function TcpSimulation({ params }: { params: Record<string, unknown> }) {
  const initialThresh =
    Number.isFinite(Number(params.initialSsthresh))
      ? numParam(params, 'initialSsthresh', 16, 4, 32)
      : numParam(params, 'ssthresh', 16, 4, 32);
  const [ssthresh, setSsthresh] = useState(initialThresh);
  const [lossRtt, setLossRtt] = useState(() => numParam(params, 'lossRtt', 8, 3, 15));
  const [lossKind, setLossKind] = useState<'dup_ack' | 'timeout'>(() =>
    params.lossType === 'timeout' || params.lossKind === 'timeout' ? 'timeout' : 'dup_ack',
  );
  const [step, setStep] = useState(17);
  const [playing, setPlaying] = useState(false);

  const trace = useMemo(() => simulateTcp(ssthresh, lossRtt, lossKind, 18), [ssthresh, lossRtt, lossKind]);

  useEffect(() => {
    if (!playing) return;
    if (step >= trace.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setStep((s) => Math.min(trace.length - 1, s + 1)), 450);
    return () => clearTimeout(timer);
  }, [playing, step, trace.length]);

  const maxY = Math.max(20, ...trace.map((p) => Math.max(p.cwnd, p.ssthresh))) + 2;
  const visible = trace.slice(0, step + 1);
  const current = visible[visible.length - 1];
  const mapX = (rtt: number) => 44 + ((rtt - 1) / (trace.length - 1)) * 520;
  const mapY = (val: number) => 205 - (val / maxY) * 175;

  return (
    <div className="kw-sim">
      <div className="kw-sim-controls-grid">
        <label className="kw-sim-control">
          <span>Initial ssthresh: {ssthresh} MSS</span>
          <input type="range" min={4} max={32} value={ssthresh} onChange={(e) => setSsthresh(e.target.valueAsNumber)} />
        </label>
        <label className="kw-sim-control">
          <span>Packet loss at RTT: {lossRtt}</span>
          <input type="range" min={3} max={15} value={lossRtt} onChange={(e) => setLossRtt(e.target.valueAsNumber)} />
        </label>
        <label className="kw-sim-control">
          <span>Loss event</span>
          <select value={lossKind} onChange={(e) => setLossKind(e.target.value as 'dup_ack' | 'timeout')}>
            <option value="dup_ack">3 Duplicate ACKs (Fast Recovery)</option>
            <option value="timeout">RTO Timeout (Slow Start Reset)</option>
          </select>
        </label>
      </div>

      <svg className="kw-sim-svg" viewBox="0 0 600 248" role="img" aria-label="TCP congestion window simulation">
        <line x1="48" y1="205" x2="574" y2="205" className="kw-svg-axis" />
        <line x1="48" y1="26" x2="48" y2="205" className="kw-svg-axis" />
        {[0, Math.round(maxY / 2), Math.round(maxY)].map((tick) => (
          <g key={`yt-${tick}`}>
            <line x1="44" y1={mapY(tick)} x2="48" y2={mapY(tick)} className="kw-svg-axis" />
            <text x="40" y={mapY(tick) + 3.5} textAnchor="end" className="kw-svg-tick">{tick}</text>
          </g>
        ))}
        {[1, 6, 12, 18].map((rtt) => (
          <g key={`xt-${rtt}`}>
            <line x1={mapX(rtt)} y1="205" x2={mapX(rtt)} y2="209" className="kw-svg-axis" />
            <text x={mapX(rtt)} y="220" textAnchor="middle" className="kw-svg-tick">{rtt}</text>
          </g>
        ))}
        <polyline
          fill="none"
          className="kw-svg-thresh"
          points={visible.map((p) => `${mapX(p.rtt)},${mapY(p.ssthresh)}`).join(' ')}
        />
        <polyline
          fill="none"
          className="kw-svg-line"
          points={visible.map((p) => `${mapX(p.rtt)},${mapY(p.cwnd)}`).join(' ')}
        />
        {visible.map((p) => (
          <circle
            key={p.rtt}
            cx={mapX(p.rtt)}
            cy={mapY(p.cwnd)}
            r={p.rtt === lossRtt ? 5.5 : 3.5}
            className={p.rtt === lossRtt ? 'kw-svg-point-loss' : 'kw-svg-point'}
          >
            <title>
              RTT {p.rtt}: cwnd={p.cwnd}, ssthresh={p.ssthresh} ({p.phase})
            </title>
          </circle>
        ))}
        <text x="310" y="238" textAnchor="middle" className="kw-svg-label">Round-Trip Time (RTT)</text>
        <text x="52" y="18" className="kw-svg-label">cwnd (MSS)</text>
        <g transform="translate(390, 12)">
          <line x1="0" y1="4" x2="18" y2="4" className="kw-svg-line" />
          <text x="24" y="8" className="kw-svg-tick">cwnd</text>
          <line x1="72" y1="4" x2="90" y2="4" className="kw-svg-thresh" />
          <text x="96" y="8" className="kw-svg-tick">ssthresh</text>
        </g>
      </svg>

      <div className="kw-sim-status-row" role="status">
        <span>
          <strong>RTT {current.rtt}:</strong> cwnd = {current.cwnd} MSS, ssthresh = {current.ssthresh} MSS · {current.phase}
        </span>
      </div>
      <PlaybackBar
        step={step}
        total={trace.length}
        playing={playing}
        onTogglePlay={() => {
          if (step >= trace.length - 1) setStep(0);
          setPlaying((p) => !p);
        }}
        onPrev={() => setStep((s) => Math.max(0, s - 1))}
        onNext={() => setStep((s) => Math.min(trace.length - 1, s + 1))}
        onReset={() => {
          setPlaying(false);
          setStep(0);
        }}
      />
    </div>
  );
}

function CpuSimulation({ params }: { params: Record<string, unknown> }) {
  const [algo, setAlgo] = useState<'fcfs' | 'sjf' | 'rr'>(() =>
    params.algorithm === 'fcfs' ? 'fcfs' : params.algorithm === 'sjf' ? 'sjf' : 'rr',
  );
  const [quantum, setQuantum] = useState(() => numParam(params, 'quantum', 2, 1, 6));
  const procs = useMemo<ProcSpec[]>(() => {
    if (Array.isArray(params.processes)) {
      const parsed = params.processes
        .map((p, idx) => {
          if (!p || typeof p !== 'object') return null;
          const o = p as Record<string, unknown>;
          return {
            name: String(o.name ?? `P${idx + 1}`).slice(0, 12),
            arrival: Math.max(0, Math.min(20, Number(o.arrival) || 0)),
            burst: Math.max(1, Math.min(15, Number(o.burst) || 3)),
          };
        })
        .filter((p): p is ProcSpec => Boolean(p))
        .slice(0, 8);
      if (parsed.length) return parsed;
    }
    return [
      { name: 'P1', arrival: 0, burst: 5 },
      { name: 'P2', arrival: 1, burst: 3 },
      { name: 'P3', arrival: 2, burst: 4 },
      { name: 'P4', arrival: 3, burst: 2 },
    ];
  }, [params.processes]);

  const result = useMemo(() => simulateCpu(procs, algo, quantum), [procs, algo, quantum]);
  const totalTime = Math.max(1, result.slots[result.slots.length - 1]?.end ?? 1);

  return (
    <div className="kw-sim">
      <div className="kw-sim-controls-grid">
        <label className="kw-sim-control">
          <span>Scheduling policy</span>
          <select value={algo} onChange={(e) => setAlgo(e.target.value as 'fcfs' | 'sjf' | 'rr')}>
            <option value="fcfs">First-Come First-Served (FCFS)</option>
            <option value="sjf">Shortest Job First (SJF)</option>
            <option value="rr">Round Robin (RR)</option>
          </select>
        </label>
        {algo === 'rr' && (
          <label className="kw-sim-control">
            <span>Time quantum: {quantum}</span>
            <input type="range" min={1} max={6} value={quantum} onChange={(e) => setQuantum(e.target.valueAsNumber)} />
          </label>
        )}
      </div>

      <div className="kw-gantt" role="img" aria-label="CPU scheduling Gantt chart">
        {result.slots.map((slot, i) => (
          <div
            key={i}
            className={`kw-gantt-slot kw-series-bg-${procs.findIndex((p) => p.name === slot.name) % 5}`}
            style={{ width: `${((slot.end - slot.start) / totalTime) * 100}%` }}
            title={`${slot.name}: ${slot.start}–${slot.end}`}
          >
            <strong>{slot.name}</strong>
            <small>{slot.start}–{slot.end}</small>
          </div>
        ))}
      </div>

      <div className="kw-sim-status-row" role="status">
        <span>Avg waiting time: <strong>{result.avgWait}</strong></span>
        <span>Avg turnaround time: <strong>{result.avgTurnaround}</strong></span>
      </div>
    </div>
  );
}

function MemorySimulation({ params }: { params: Record<string, unknown> }) {
  const [strategy, setStrategy] = useState<'first' | 'best' | 'worst'>('first');
  const blocks = useMemo(() => numArrayParam(params, 'blocks', [100, 500, 200, 300, 600]), [params]);
  const requests = useMemo(() => numArrayParam(params, 'requests', [212, 417, 112, 426]), [params]);

  const allocation = useMemo(() => {
    const remaining = [...blocks];
    const assigned = blocks.map(() => [] as { reqIdx: number; size: number }[]);
    const failed: number[] = [];

    requests.forEach((req, reqIdx) => {
      let chosen = -1;
      for (let i = 0; i < remaining.length; i++) {
        if (remaining[i] < req) continue;
        if (chosen === -1) chosen = i;
        else if (strategy === 'best' && remaining[i] < remaining[chosen]) chosen = i;
        else if (strategy === 'worst' && remaining[i] > remaining[chosen]) chosen = i;
      }
      if (chosen >= 0) {
        remaining[chosen] -= req;
        assigned[chosen].push({ reqIdx, size: req });
      } else {
        failed.push(reqIdx);
      }
    });

    return { remaining, assigned, failed };
  }, [blocks, requests, strategy]);

  return (
    <div className="kw-sim">
      <div className="kw-sim-controls-grid">
        <label className="kw-sim-control">
          <span>Allocation strategy</span>
          <select value={strategy} onChange={(e) => setStrategy(e.target.value as 'first' | 'best' | 'worst')}>
            <option value="first">First Fit</option>
            <option value="best">Best Fit</option>
            <option value="worst">Worst Fit</option>
          </select>
        </label>
      </div>
      <div className="kw-mem-blocks">
        {blocks.map((cap, i) => (
          <div key={i} className="kw-mem-block">
            <div className="kw-mem-block-head">
              <strong>Block {i + 1}</strong>
              <span>{cap} KB ({allocation.remaining[i]} KB free)</span>
            </div>
            <div className="kw-mem-bar">
              {allocation.assigned[i].map((item) => (
                <div
                  key={item.reqIdx}
                  className={`kw-mem-used kw-series-bg-${item.reqIdx % 5}`}
                  style={{ width: `${(item.size / cap) * 100}%` }}
                >
                  P{item.reqIdx + 1} ({item.size})
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="kw-status-note" role="status">
        {allocation.failed.length === 0
          ? 'All processes allocated successfully.'
          : `Unallocated processes due to fragmentation: ${allocation.failed.map((i) => `P${i + 1} (${requests[i]} KB)`).join(', ')}`}
      </p>
    </div>
  );
}

function NormalDistSimulation({ params }: { params: Record<string, unknown> }) {
  const [mean, setMean] = useState(() => numParam(params, 'mean', 0, -5, 5));
  const [sd, setSd] = useState(() => numParam(params, 'stdDev', 1, 0.4, 3));
  const [zCutoff, setZCutoff] = useState(1);

  const points = useMemo(() => {
    const arr: { x: number; y: number }[] = [];
    for (let i = 0; i <= 80; i++) {
      const x = -8 + (i * 16) / 80;
      arr.push({ x, y: normalPdf(x, mean, sd) });
    }
    return arr;
  }, [mean, sd]);

  const maxY = Math.max(0.45, ...points.map((p) => p.y));
  const mapX = (x: number) => 36 + ((x + 8) / 16) * 528;
  const mapY = (y: number) => 196 - (y / maxY) * 168;

  // Approximate P(|X - mean| <= zCutoff * sd) via numerical Simpson integration.
  const prob = useMemo(() => {
    const lo = mean - zCutoff * sd;
    const hi = mean + zCutoff * sd;
    const steps = 100;
    const h = (hi - lo) / steps;
    let sum = normalPdf(lo, mean, sd) + normalPdf(hi, mean, sd);
    for (let i = 1; i < steps; i++) {
      sum += (i % 2 === 0 ? 2 : 4) * normalPdf(lo + i * h, mean, sd);
    }
    return Math.min(100, Math.max(0, (sum * h) / 3 * 100));
  }, [mean, sd, zCutoff]);

  const shaded = points.filter((p) => p.x >= mean - zCutoff * sd && p.x <= mean + zCutoff * sd);

  return (
    <div className="kw-sim">
      <div className="kw-sim-controls-grid">
        <label className="kw-sim-control">
          <span>Mean (μ): {mean.toFixed(1)}</span>
          <input type="range" min={-5} max={5} step={0.1} value={mean} onChange={(e) => setMean(e.target.valueAsNumber)} />
        </label>
        <label className="kw-sim-control">
          <span>Std Dev (σ): {sd.toFixed(1)}</span>
          <input type="range" min={0.4} max={3} step={0.1} value={sd} onChange={(e) => setSd(e.target.valueAsNumber)} />
        </label>
        <label className="kw-sim-control">
          <span>Band (±z·σ): ±{zCutoff.toFixed(1)}σ</span>
          <input type="range" min={0.5} max={3} step={0.1} value={zCutoff} onChange={(e) => setZCutoff(e.target.valueAsNumber)} />
        </label>
      </div>
      <svg className="kw-sim-svg" viewBox="0 0 600 225" role="img" aria-label="Normal distribution curve">
        <line x1="36" y1="196" x2="564" y2="196" className="kw-svg-axis" />
        <line x1={mapX(mean)} y1="24" x2={mapX(mean)} y2="196" className="kw-svg-thresh" />
        {[-2, -1, 0, 1, 2].map((k) => {
          const xv = mean + k * sd;
          if (xv < -7.5 || xv > 7.5) return null;
          return (
            <g key={k}>
              <line x1={mapX(xv)} y1="196" x2={mapX(xv)} y2="200" className="kw-svg-axis" />
              <text x={mapX(xv)} y="210" textAnchor="middle" className="kw-svg-tick">
                {k === 0 ? 'μ' : `${k > 0 ? `+${k}` : k}σ`}
              </text>
            </g>
          );
        })}
        {shaded.length > 1 && (
          <polygon
            className="kw-svg-area"
            points={`${mapX(shaded[0].x)},196 ${shaded.map((p) => `${mapX(p.x)},${mapY(p.y)}`).join(' ')} ${mapX(shaded[shaded.length - 1].x)},196`}
          />
        )}
        <polyline
          fill="none"
          className="kw-svg-line"
          points={points.map((p) => `${mapX(p.x)},${mapY(p.y)}`).join(' ')}
        />
        <text x="300" y="222" textAnchor="middle" className="kw-svg-label">
          x (μ = {mean.toFixed(1)}, σ = {sd.toFixed(1)})
        </text>
      </svg>
      <p className="kw-status-note" role="status">
        Area within [{(mean - zCutoff * sd).toFixed(2)}, {(mean + zCutoff * sd).toFixed(2)}] is approximately{' '}
        <strong>{prob.toFixed(1)}%</strong>.
      </p>
    </div>
  );
}

function MathFunctionSimulation({ params }: { params: Record<string, unknown> }) {
  const [family, setFamily] = useState<'linear' | 'quadratic' | 'sine' | 'exponential'>(() => {
    const f = String(params.family ?? 'quadratic');
    return f === 'linear' || f === 'sine' || f === 'exponential' ? f : 'quadratic';
  });
  const [a, setA] = useState(() => numParam(params, 'a', 1, -3, 3));
  const [b, setB] = useState(() => numParam(params, 'b', 0, -4, 4));

  const points = useMemo(() => {
    const arr: { x: number; y: number }[] = [];
    for (let i = 0; i <= 80; i++) {
      const x = -5 + (i * 10) / 80;
      const y =
        family === 'linear'
          ? a * x + b
          : family === 'quadratic'
            ? a * x * x + b
            : family === 'sine'
              ? a * Math.sin(x + b)
              : Math.min(20, Math.exp(a * x * 0.4) + b);
      arr.push({ x, y });
    }
    return arr;
  }, [family, a, b]);

  const minY = Math.min(-5, ...points.map((p) => p.y));
  const maxY = Math.max(5, ...points.map((p) => p.y));
  const mapX = (x: number) => 44 + ((x + 5) / 10) * 516;
  const mapY = (y: number) => 195 - ((y - minY) / Math.max(1, maxY - minY)) * 165;

  return (
    <div className="kw-sim">
      <div className="kw-sim-controls-grid">
        <label className="kw-sim-control">
          <span>Function family</span>
          <select value={family} onChange={(e) => setFamily(e.target.value as typeof family)}>
            <option value="linear">y = a·x + b</option>
            <option value="quadratic">y = a·x² + b</option>
            <option value="sine">y = a·sin(x + b)</option>
            <option value="exponential">y = exp(0.4·a·x) + b</option>
          </select>
        </label>
        <label className="kw-sim-control">
          <span>Parameter a: {a.toFixed(1)}</span>
          <input type="range" min={-3} max={3} step={0.1} value={a} onChange={(e) => setA(e.target.valueAsNumber)} />
        </label>
        <label className="kw-sim-control">
          <span>Parameter b: {b.toFixed(1)}</span>
          <input type="range" min={-4} max={4} step={0.1} value={b} onChange={(e) => setB(e.target.valueAsNumber)} />
        </label>
      </div>
      <svg className="kw-sim-svg" viewBox="0 0 600 220" role="img" aria-label="Interactive math function plot">
        <line x1="44" y1={mapY(0)} x2="560" y2={mapY(0)} className="kw-svg-axis" />
        <line x1={mapX(0)} y1="24" x2={mapX(0)} y2="200" className="kw-svg-axis" />
        <polyline fill="none" className="kw-svg-line" points={points.map((p) => `${mapX(p.x)},${mapY(p.y)}`).join(' ')} />
      </svg>
    </div>
  );
}

function StepSolutionSimulation({ params }: { params: Record<string, unknown> }) {
  const steps = useMemo(() => {
    if (Array.isArray(params.steps)) {
      return params.steps
        .map((s, i) => {
          if (typeof s === 'string') return { title: `Step ${i + 1}`, detail: s };
          if (s && typeof s === 'object') {
            const o = s as Record<string, unknown>;
            return {
              title: String(o.title ?? `Step ${i + 1}`),
              detail: String(o.detail ?? o.expression ?? o.explanation ?? ''),
            };
          }
          return null;
        })
        .filter((s): s is { title: string; detail: string } => Boolean(s));
    }
    return [{ title: 'Step 1', detail: 'Provide a steps array in params to walk through each derivation step.' }];
  }, [params.steps]);

  const [revealed, setRevealed] = useState(1);

  return (
    <div className="kw-sim">
      <ol className="kw-step-list">
        {steps.slice(0, revealed).map((s, i) => (
          <li key={i} className="kw-step-item">
            <strong>{s.title}</strong>
            <p>{s.detail}</p>
          </li>
        ))}
      </ol>
      <div className="kw-deck-controls">
        <button type="button" className="secondary" disabled={revealed <= 1} onClick={() => setRevealed((r) => Math.max(1, r - 1))}>
          Hide step
        </button>
        <button type="button" className="primary" disabled={revealed >= steps.length} onClick={() => setRevealed((r) => Math.min(steps.length, r + 1))}>
          Reveal next step ({revealed}/{steps.length})
        </button>
      </div>
    </div>
  );
}

function AlgorithmStepSimulation({
  simKind,
  params,
}: {
  simKind: 'sorting' | 'binary-search' | 'bfs' | 'dfs' | 'lru';
  params: Record<string, unknown>;
}) {
  const values = useMemo(() => numArrayParam(params, 'values', [7, 2, 9, 4, 1, 6, 3]), [params]);
  const target = numParam(params, 'target', values[Math.floor(values.length / 2)] ?? 4, -999, 999);
  const capacity = numParam(params, 'capacity', 3, 1, 8);
  const frames = useMemo(() => {
    if (simKind === 'sorting') return sorting(values);
    if (simKind === 'binary-search') return binarySearch(values, target);
    if (simKind === 'lru') return lru(values, capacity);
    const edges: [number, number][] = Array.isArray(params.edges)
      ? params.edges
          .map((e): [number, number] | null => {
            if (Array.isArray(e) && e.length >= 2) {
              const a = Number(e[0]);
              const b = Number(e[1]);
              return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
            }
            if (e && typeof e === 'object') {
              const o = e as Record<string, unknown>;
              const a = Number(o.from ?? o.source);
              const b = Number(o.to ?? o.target);
              return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
            }
            return null;
          })
          .filter((pair): pair is [number, number] => Boolean(pair))
      : values.slice(1).map((_, i) => [i, i + 1] as [number, number]);
    return traversal(values, edges, simKind === 'dfs');
  }, [simKind, values, target, capacity, params.edges]);

  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const safeStep = Math.min(step, Math.max(0, frames.length - 1));
  const frame = frames[safeStep];
  const maxVal = Math.max(1, ...values.map(Math.abs));

  useEffect(() => {
    if (!playing) return;
    if (safeStep >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setStep((s) => Math.min(frames.length - 1, s + 1)), 550);
    return () => clearTimeout(timer);
  }, [playing, safeStep, frames.length]);

  return (
    <div className="kw-sim">
      <div className="kw-algo-bars">
        {frame?.values.map((v, i) => (
          <div key={i} className={`kw-algo-bar-col ${frame.active.includes(i) ? 'is-active' : ''}`}>
            {simKind === 'sorting' && (
              <div
                className="kw-algo-bar"
                style={{ height: `${Math.max(14, (Math.abs(v) / maxVal) * 90)}px` }}
              />
            )}
            <span className="kw-algo-cell">{v}</span>
          </div>
        ))}
      </div>
      <p className="kw-sim-status-row" role="status">
        {frame?.message}
      </p>
      <PlaybackBar
        step={safeStep}
        total={frames.length}
        playing={playing}
        onTogglePlay={() => {
          if (safeStep >= frames.length - 1) setStep(0);
          setPlaying((p) => !p);
        }}
        onPrev={() => setStep((s) => Math.max(0, s - 1))}
        onNext={() => setStep((s) => Math.min(frames.length - 1, s + 1))}
        onReset={() => {
          setPlaying(false);
          setStep(0);
        }}
      />
    </div>
  );
}

function PlaybackBar({
  step,
  total,
  playing,
  onTogglePlay,
  onPrev,
  onNext,
  onReset,
}: {
  step: number;
  total: number;
  playing: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onReset: () => void;
}) {
  return (
    <div className="kw-deck-controls">
      <div className="kw-subtoolbar-group">
        <button type="button" className="secondary" onClick={onTogglePlay}>
          {playing ? <Pause size={13} /> : <Play size={13} />}
          <span>{playing ? 'Pause' : 'Play'}</span>
        </button>
        <button type="button" className="kw-mini-btn" disabled={step <= 0} onClick={onPrev} aria-label="Previous step">
          <SkipBack size={13} />
        </button>
        <button type="button" className="kw-mini-btn" disabled={step >= total - 1} onClick={onNext} aria-label="Next step">
          <SkipForward size={13} />
        </button>
        <button type="button" className="kw-mini-btn" onClick={onReset} aria-label="Reset simulation">
          <RotateCcw size={13} />
        </button>
      </div>
      <span className="kw-status-note">
        Step {step + 1} / {total}
      </span>
    </div>
  );
}

export default SimulationEngine;
