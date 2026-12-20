// Feeds deliver bus events and an interpolated scenario time. LIVE = local MQTT over WebSocket as a
// read-only observer client. REPLAY = a recorded runs/<id>/events.jsonl served by the engine. The UI
// always shows which one it is looking at; there is no silent switching between them.
import mqtt from 'mqtt';
import { emptyView, reduce, type Ev, type SimView, type TruthFrame, type TruthVehicle } from './state';
import { setMuted, audio } from './audio';

export interface Feed {
  readonly kind: 'live' | 'replay';
  readonly label: string;
  /** Scenario time (absolute ms) to render now. */
  now(): number;
  /** Observer view state at render time. */
  view(): SimView;
  /** Two truth frames around render time and the blend factor. */
  truth(): { a?: TruthFrame; b?: TruthFrame; f: number; bgA?: TruthFrame; bgB?: TruthFrame; bgF: number };
  onChange(fn: () => void): () => void;
  close(): void;
}

export function mqttWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/mqtt`;
}

// ------------------------------------------------------------------------------------------ live ----
export class LiveFeed implements Feed {
  readonly kind = 'live' as const;
  label = 'LIVE · local bus';
  private client: mqtt.MqttClient;
  private v: SimView = emptyView();
  private prev?: TruthFrame;
  private cur?: TruthFrame;
  private bgPrev?: TruthFrame;
  private bgCur?: TruthFrame;
  private recvWall = 0;
  private listeners = new Set<() => void>();
  connected = false;

  constructor(opts: { prefix?: 'observer' | 'phone'; topics?: string[] } = {}) {
    const prefix = opts.prefix ?? 'observer';
    this.client = mqtt.connect(mqttWsUrl(), { clientId: `${prefix}-${Math.random().toString(16).slice(2, 10)}`, reconnectPeriod: 1500, protocolVersion: 4 });
    this.client.on('connect', () => {
      this.connected = true;
      // sim/mute (retained): device-wide mute set from any page or the phone; applies here at once
      this.client.subscribe([...(opts.topics ?? ['sim/run', 'sim/reset', 'sim/truth', 'obs/#', 'io/#', 'bridge/#', 'v1/#']), 'sim/mute']);
      this.emit();
    });
    this.client.on('close', () => { this.connected = false; this.emit(); });
    this.client.on('message', (tp, buf) => {
      let p: any;
      try { p = JSON.parse(buf.toString()); } catch { return; }
      if (tp === 'sim/mute') { if (typeof p?.muted === 'boolean' && p.muted !== audio.muted) setMuted(p.muted, 'engine'); return; }
      if (tp === 'sim/reset') { this.v = emptyView(); this.prev = this.cur = this.bgPrev = this.bgCur = undefined; this.emit(); return; }
      if (tp === 'sim/truth') {
        const f = p as TruthFrame;
        if (this.cur && f.t < this.cur.t) { this.prev = undefined; this.bgPrev = undefined; }
        this.prev = this.cur; this.cur = f; this.recvWall = performance.now();
        if (f.full) { this.bgPrev = this.bgCur; this.bgCur = f; }
      }
      const t = typeof p?.t === 'number' && p.t > 1e12 ? p.t : this.cur?.t ?? 0;
      reduce(this.v, { tp, t, p });
      if (tp !== 'sim/truth') this.emit();
    });
  }
  private stepMs() { const sp = this.v.run?.speed ?? 1; return sp > 0 ? 100 / sp : 16; }
  private frac() { return Math.max(0, Math.min(1, (performance.now() - this.recvWall) / this.stepMs())); }
  now() {
    if (!this.cur) return this.v.t;
    if (!this.prev || this.v.run?.status !== 'running') return this.cur.t;
    return this.prev.t + (this.cur.t - this.prev.t) * this.frac();
  }
  view() { return this.v; }
  truth() {
    const running = this.v.run?.status === 'running';
    const f = running && this.prev ? this.frac() : 1;
    const nowT = this.now();
    let bgF = 1;
    if (running && this.bgPrev && this.bgCur && this.bgCur.t > this.bgPrev.t) bgF = Math.max(0, Math.min(1.5, (nowT - this.bgPrev.t) / (this.bgCur.t - this.bgPrev.t)));
    return { a: this.prev ?? this.cur, b: this.cur, f, bgA: this.bgPrev ?? this.bgCur, bgB: this.bgCur, bgF: Math.min(1, bgF) };
  }
  onChange(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const l of this.listeners) l(); }
  close() { this.client.end(true); }
}

// ---------------------------------------------------------------------------------------- replay ----
export class ReplayFeed implements Feed {
  readonly kind = 'replay' as const;
  readonly label: string;
  private events: Ev[] = [];       // non-truth, sorted by t
  private frames: TruthFrame[] = [];
  private bgFrames: TruthFrame[] = [];
  private v: SimView = emptyView();
  private applied = 0;
  private listeners = new Set<() => void>();
  t = 0;
  t0 = 0;
  t1 = 0;
  playing = false;
  rate = 1;
  private lastWall = 0;
  private raf = 0;

  constructor(readonly runId: string, lines: Ev[]) {
    this.label = `REPLAY · ${runId}`;
    for (const e of lines) {
      if (e.tp === 'sim/truth') {
        this.frames.push(e.p);
        if (e.p.full) this.bgFrames.push(e.p);
      } else if (!e.tp.startsWith('sim/dev/') && e.tp !== 'radio/tx' && !e.tp.startsWith('radio/tx/')) {
        this.events.push(e);
      }
    }
    // the first sim/run of a run is recorded with t of the previous run; pin it to the start
    const firstT = this.frames[0]?.t ?? 0;
    for (const e of this.events) if (e.t < firstT - 1000 || e.t > firstT + 3600e3) e.t = firstT - 1;
    this.events.sort((a, b) => a.t - b.t);
    this.frames.sort((a, b) => a.t - b.t);
    this.t0 = this.frames[0]?.t ?? 0;
    this.t1 = this.frames[this.frames.length - 1]?.t ?? 0;
    this.t = this.t0;
  }

  static async load(runId: string): Promise<ReplayFeed> {
    const r = await fetch(`/engine/api/runs/${encodeURIComponent(runId)}/events`);
    if (!r.ok) throw new Error(`run ${runId} not found (${r.status})`);
    const text = await r.text();
    const lines: Ev[] = [];
    for (const l of text.split('\n')) {
      if (!l) continue;
      try { const o = JSON.parse(l); lines.push({ tp: o.tp, t: o.t, p: o.p }); } catch { /* partial line */ }
    }
    return new ReplayFeed(runId, lines);
  }

  seek(t: number) {
    t = Math.max(this.t0, Math.min(this.t1, t));
    if (t < this.t) { this.v = emptyView(); this.applied = 0; }
    this.t = t;
    while (this.applied < this.events.length && this.events[this.applied].t <= t) reduce(this.v, this.events[this.applied++]);
    this.v.t = t;
    const fr = this.frameAt(t);
    if (fr.b) this.v.cell = fr.b.cell;
    this.emit();
  }
  play(rate = this.rate) {
    this.rate = rate; this.playing = true; this.lastWall = performance.now();
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.playing) return;
      const w = performance.now();
      this.seek(this.t + (w - this.lastWall) * this.rate);
      this.lastWall = w;
      if (this.t >= this.t1) { this.playing = false; this.emit(); return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.emit();
  }
  pause() { this.playing = false; cancelAnimationFrame(this.raf); this.emit(); }
  now() { return this.t; }
  view() { return this.v; }
  private frameAt(t: number, arr = this.frames) {
    let lo = 0, hi = arr.length - 1;
    if (hi < 0) return { f: 0 } as { a?: TruthFrame; b?: TruthFrame; f: number };
    if (t <= arr[0].t) return { a: arr[0], b: arr[0], f: 0 };
    if (t >= arr[hi].t) return { a: arr[hi], b: arr[hi], f: 1 };
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m; else hi = m; }
    const a = arr[lo], b = arr[hi];
    return { a, b, f: (t - a.t) / (b.t - a.t || 1) };
  }
  truth() {
    const fg = this.frameAt(this.t);
    const bg = this.frameAt(this.t, this.bgFrames);
    return { a: fg.a, b: fg.b, f: fg.f, bgA: bg.a, bgB: bg.b, bgF: bg.f };
  }
  frames10Hz() { return this.frames; }
  onChange(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const l of this.listeners) l(); }
  close() { this.pause(); }
}

// ------------------------------------------------------------------------- vehicle interpolation ----
export interface VehiclePose extends TruthVehicle { }

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const lerpAngle = (a: number, b: number, f: number) => { let d = ((b - a + 540) % 360) - 180; return (a + d * f + 360) % 360; };

/** Interpolated poses for all vehicles (equipped from 10 Hz frames, background from 2 Hz frames). */
export function poses(feed: Feed): VehiclePose[] {
  const { a, b, f, bgA, bgB, bgF } = feed.truth();
  if (!b) return [];
  const out: VehiclePose[] = [];
  const blend = (va: TruthVehicle | undefined, vb: TruthVehicle, k: number): VehiclePose => {
    if (!va) return vb;
    return {
      ...vb, lon: lerp(va.lon, vb.lon, k), lat: lerp(va.lat, vb.lat, k), h: lerpAngle(va.h, vb.h, k), v: lerp(va.v, vb.v, k),
      ch: lerp(va.ch, vb.ch, k), w: va.w !== undefined && vb.w !== undefined ? lerp(va.w, vb.w, k) : vb.w,
      s: va.s !== undefined && vb.s !== undefined ? lerp(va.s, vb.s, k) : vb.s, lo: va.lo !== undefined && vb.lo !== undefined ? lerp(va.lo, vb.lo, k) : vb.lo,
    };
  };
  const am = new Map((a?.vehicles ?? []).map((v) => [v.id, v]));
  for (const v of b.vehicles) if (!v.bg) out.push(blend(am.get(v.id), v, f));
  if (bgB) {
    const bm = new Map((bgA?.vehicles ?? []).filter((v) => v.bg).map((v) => [v.id, v]));
    for (const v of bgB.vehicles) if (v.bg) out.push(blend(bm.get(v.id), v, bgF));
  }
  return out;
}
