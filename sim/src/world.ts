// Simulated world: kinematics, drivers, background traffic and sensor synthesis.
// The world produces SENSOR INPUTS (GPS, light, connectivity) and reacts to device OUTPUTS
// (buzzer/phone alerts, strobe) through a driver model. It never makes firmware decisions.
import { Route, type Carriageway, type LngLat } from '../../shared/route';
import type { Scenario, VehicleSpec, VehicleKind, ScriptStep } from '../../shared/scenarios';
import { Rng, hashSeed } from './rng';

export interface VehicleState {
  id: string;
  label: string;
  kind: VehicleKind;
  equipped: boolean;
  role?: 'truck' | 'receiver';
  cw: Carriageway;
  ch: number;
  v: number;            // m/s
  a: number;            // m/s^2 (last step)
  lateral: number;      // current offset (+ right of travel)
  lateralTarget: number;
  cruise: number;       // desired speed m/s
  target: number;       // driver-chosen speed m/s (<= cruise)
  brake: boolean;
  wheelAngle: number;   // radians travelled by the wheel (for rendering)
  steer: number;        // curvature-derived steering angle (rad)
  bg: boolean;
  spec?: VehicleSpec;
  // scripted stop
  stopCh?: number;
  stopLateral?: number;
  stopped?: boolean;
  resumeAcc?: number;
  scriptDone: boolean[];
  pendingButton?: boolean;
  // driver model
  cue?: { kind: 'alert' | 'strobe'; level: number; state: string; distM: number; atS: number };
  reactAtS?: number;
  reason?: string;
  gpsErr: [number, number];
  length: number;
  width: number;
}

export interface CellOverride { [id: string]: 'auto' | 'down' | 'data' | 'sms' }

const IDM = { a: 1.2, b: 2.0, T: 1.4, s0: 4, delta: 4 };
const LANES = [-1.75, 1.75];

export function dims(kind: VehicleKind): { length: number; width: number } {
  switch (kind) {
    case 'truck': return { length: 10.2, width: 2.5 };
    case 'bus': return { length: 12, width: 2.6 };
    case 'lcv': return { length: 5.2, width: 1.9 };
    case 'two-wheeler': return { length: 2.0, width: 0.8 };
    default: return { length: 4.3, width: 1.8 };
  }
}

export class World {
  readonly vehicles: VehicleState[] = [];
  t = 0; // seconds since scenario start
  private rng: Rng;
  private bgSeq = 0;
  readonly speedScale: { factor: number; source: string };
  constructor(readonly route: Route, readonly sc: Scenario, seed: number, speedScale = { factor: 1, source: 'offline-seeded' }) {
    this.rng = new Rng(hashSeed(sc.id, seed));
    this.speedScale = speedScale;
    for (const s of sc.vehicles) this.vehicles.push(this.fromSpec(s));
    this.seedBackground();
  }

  private fromSpec(s: VehicleSpec): VehicleState {
    const d = dims(s.kind);
    return {
      id: s.id, label: s.label, kind: s.kind, equipped: !!s.device, role: s.device?.role, cw: s.cw, ch: s.ch0,
      v: s.kmh / 3.6, a: 0, lateral: s.lateralM, lateralTarget: s.lateralM, cruise: s.kmh / 3.6, target: s.kmh / 3.6,
      brake: false, wheelAngle: 0, steer: 0, bg: false, spec: s, scriptDone: (s.script ?? []).map(() => false),
      gpsErr: [0, 0], length: d.length, width: d.width,
    };
  }

  private bgProfile(): { kind: VehicleKind; kmh: number } {
    // Offline seeded night mix for a 4/6-lane NH (synthetic, not measured). Scaled by live flow when available.
    const r = this.rng.next();
    const f = this.speedScale.factor;
    if (r < 0.38) return { kind: 'truck', kmh: this.rng.gauss(56, 6) * f };
    if (r < 0.48) return { kind: 'bus', kmh: this.rng.gauss(66, 6) * f };
    if (r < 0.58) return { kind: 'lcv', kmh: this.rng.gauss(62, 7) * f };
    if (r < 0.66) return { kind: 'two-wheeler', kmh: this.rng.gauss(52, 6) * f };
    return { kind: 'car', kmh: this.rng.gauss(78, 8) * f };
  }

  private spawnBg(cw: Carriageway, ch: number, lane: number) {
    const p = this.bgProfile();
    // heavy vehicles keep left (lane 1)
    const laneOff = p.kind === 'truck' || p.kind === 'two-wheeler' ? LANES[0] : LANES[lane];
    const d = dims(p.kind);
    const v = Math.max(8, p.kmh / 3.6);
    this.vehicles.push({
      id: `BG-${cw}-${++this.bgSeq}`, label: p.kind, kind: p.kind, equipped: false, cw, ch, v, a: 0, lateral: laneOff,
      lateralTarget: laneOff, cruise: v, target: v, brake: false, wheelAngle: 0, steer: 0, bg: true,
      scriptDone: [], gpsErr: [0, 0], length: d.length, width: d.width,
    });
  }

  private equippedClear(cw: Carriageway, ch: number) {
    return this.vehicles.every((v) => v.bg || v.cw !== cw || Math.abs(v.ch - ch) > 120);
  }

  private seedBackground() {
    const [a, b] = this.sc.background.window;
    const sp = this.sc.background.perLaneSpacingM;
    for (const cw of ['NB', 'SB'] as Carriageway[]) {
      const L = this.route.get(cw).length;
      const [lo, hi] = cw === 'NB' ? [a, b] : [L - b, L - a];
      for (let lane = 0; lane < 2; lane++) {
        let ch = lo + this.rng.range(0, sp);
        while (ch < hi) {
          if (this.equippedClear(cw, ch)) this.spawnBg(cw, ch, lane);
          ch += sp * this.rng.range(0.55, 1.6);
        }
      }
    }
  }

  private recycle() {
    const [a, b] = this.sc.background.window;
    for (const v of this.vehicles) {
      if (!v.bg) continue;
      const L = this.route.get(v.cw).length;
      const [lo, hi] = v.cw === 'NB' ? [a, b] : [L - b, L - a];
      if (v.ch > hi) {
        // re-enter upstream if the entry is clear
        const entry = lo + this.rng.range(0, 40);
        const lane = v.lateral > 0 ? 1 : 0;
        const blocked = this.vehicles.some((o) => o !== v && o.cw === v.cw && Math.abs(o.lateral - v.lateral) < 1 && Math.abs(o.ch - entry) < 60);
        if (!blocked && this.equippedClear(v.cw, entry)) {
          const p = this.bgProfile();
          const d = dims(p.kind);
          Object.assign(v, { ch: entry, kind: p.kind, label: p.kind, cruise: Math.max(8, p.kmh / 3.6), length: d.length, width: d.width });
          v.v = v.cruise; v.target = v.cruise;
          v.lateral = v.lateralTarget = p.kind === 'truck' || p.kind === 'two-wheeler' ? LANES[0] : LANES[lane];
        } else {
          v.ch = hi + 1; v.v = 0; // park off-window until clear
        }
      }
    }
  }

  vehicle(id: string) { return this.vehicles.find((v) => v.id === id); }

  /** Leader in the same lane (by lateral overlap). */
  private leader(v: VehicleState): { gap: number; dv: number } | null {
    let best: { gap: number; dv: number } | null = null;
    for (const o of this.vehicles) {
      if (o === v || o.cw !== v.cw) continue;
      const overlap = Math.abs(o.lateral - v.lateral) < (o.width + v.width) / 2 + 0.2;
      if (!overlap) continue;
      const gap = o.ch - v.ch - (o.length + v.length) / 2;
      if (gap < -1) continue;
      if (!best || gap < best.gap) best = { gap: Math.max(0.1, gap), dv: v.v - o.v };
    }
    // jam head obstacle
    const jam = this.sc.background.jam;
    if (jam && v.cw === 'NB' && this.t >= jam.fromS && this.t < jam.untilS) {
      const gap = jam.headCh - v.ch;
      if (gap > -2 && (!best || gap < best.gap)) best = { gap: Math.max(0.1, gap), dv: v.v };
    }
    return best;
  }

  /** Visible strobe ahead (physical layer 1 works for every driver). Returns distance or -1. */
  private strobeAhead(v: VehicleState, strobe: Record<string, number>): number {
    let best = -1;
    for (const o of this.vehicles) {
      if (!o.equipped || o.role !== 'truck' || o.cw !== v.cw) continue;
      const mode = strobe[o.id] ?? 0;
      const reach = mode === 3 ? 450 : mode === 2 ? 250 : mode === 1 ? 300 : 0;
      const d = o.ch - v.ch;
      if (reach && d > 0 && d < reach && (best < 0 || d < best)) best = d;
    }
    return best;
  }

  step(dt: number, strobe: Record<string, number>) {
    this.t += dt;
    for (const v of this.vehicles) {
      // ---- scripts (world events: the truck driver pulls over / leaves) ----
      v.spec?.script?.forEach((s: ScriptStep, i: number) => {
        if (v.scriptDone[i]) return;
        const due = (s.atS !== undefined && this.t >= s.atS) || (s.atCh !== undefined && v.ch >= s.atCh);
        if (!due) return;
        v.scriptDone[i] = true;
        if (s.action === 'stopAt') { v.stopCh = s.ch; v.stopLateral = s.lateralM; }
        if (s.action === 'resume') { v.stopCh = undefined; v.stopped = false; v.cruise = (s.kmh ?? 40) / 3.6; v.target = v.cruise; v.resumeAcc = s.acc ?? 0.6; v.lateralTarget = -1.75; }
        if (s.action === 'button') v.pendingButton = true;
        if (s.action === 'setTarget') v.target = (s.kmh ?? 0) / 3.6;
      });

      let acc: number;
      if (v.stopCh !== undefined) {
        const rem = v.stopCh - v.ch;
        if (rem <= 0.05 || v.stopped) { v.stopped = true; v.v = 0; acc = 0; }
        else { acc = -(v.v * v.v) / (2 * rem); }
        // drift onto the shoulder during the stop
        if (v.stopLateral !== undefined) v.lateralTarget = v.stopLateral;
      } else {
        // ---- driver model ----
        if (v.spec?.driver === 'responsive' || v.bg) {
          const sd = this.strobeAhead(v, strobe);
          if (sd > 0 && (!v.cue || v.cue.kind !== 'alert')) {
            if (!v.cue) { v.cue = { kind: 'strobe', level: 2, state: 'STROBE', distM: sd, atS: this.t }; v.reactAtS = this.t + 1.5; }
            v.cue.distM = sd;
          }
          if (v.cue && v.reactAtS !== undefined && this.t >= v.reactAtS) {
            const c = v.cue;
            let tgt = v.cruise;
            if (c.kind === 'strobe') { tgt = Math.min(v.cruise, 60 / 3.6); v.reason = 'sees strobe'; }
            else if (c.state === 'CONFIRMED') { tgt = c.level >= 4 ? 40 / 3.6 : c.level === 3 ? 50 / 3.6 : 60 / 3.6; v.reason = 'warned: stopped truck'; }
            else { tgt = 65 / 3.6; v.reason = 'warned: caution'; }
            v.target = Math.min(v.cruise, tgt);
            if (c.kind === 'alert' && c.level >= 3 && v.lateral < 0) v.lateralTarget = LANES[1];
          }
          if (v.cue?.kind === 'strobe' && this.strobeAhead(v, strobe) < 0) { v.cue = undefined; v.target = v.cruise; v.reason = undefined; }
        }
        const desired = v.target;
        const ld = this.leader(v);
        const sStar = IDM.s0 + Math.max(0, v.v * IDM.T + (v.v * (ld?.dv ?? 0)) / (2 * Math.sqrt(IDM.a * IDM.b)));
        const free = 1 - Math.pow(v.v / Math.max(1, desired), IDM.delta);
        acc = IDM.a * (free - (ld ? (sStar / ld.gap) ** 2 : 0));
        // a driver choosing a lower target slows comfortably, not harshly
        if (v.v > desired + 0.3) acc = Math.min(acc, -Math.min(2.0, (v.v - desired) * 0.8));
        if (v.resumeAcc && v.v < desired) acc = Math.min(acc, v.resumeAcc);
        acc = Math.max(-7, Math.min(2.0, acc));
      }
      v.a = acc;
      v.v = Math.max(0, v.v + acc * dt);
      v.ch += v.v * dt;
      v.brake = acc < -0.4 || (v.v < 0.3 && (v.stopped ?? false));
      v.wheelAngle += (v.v * dt) / 0.5;
      const lerp = Math.min(1, dt * 0.6);
      v.lateral += (v.lateralTarget - v.lateral) * lerp;
      const geo = this.route.get(v.cw).at(v.ch);
      v.steer = Math.atan(geo.curvature * 5.5) + (v.lateralTarget - v.lateral) * 0.04;
    }
    this.recycle();
  }

  /** Feed a receiver's bridge output to its own driver (phone + buzzer are what the driver perceives). */
  onAlert(id: string, msg: { type: string; level?: number; state?: string; distM?: number }) {
    const v = this.vehicle(id);
    if (!v || v.spec?.driver !== 'responsive') return;
    if (msg.type === 'alert' || msg.type === 'update') {
      const first = !v.cue || v.cue.kind !== 'alert';
      v.cue = { kind: 'alert', level: msg.level ?? 1, state: msg.state ?? 'PROVISIONAL', distM: msg.distM ?? 0, atS: first ? this.t : v.cue!.atS };
      if (first) v.reactAtS = this.t + 1.5;
    } else if (msg.type === 'end' || msg.type === 'clear' || msg.type === 'expired') {
      v.cue = undefined; v.reactAtS = undefined; v.target = v.cruise; v.reason = msg.type === 'end' ? 'passed hazard' : msg.type;
      if (v.lateralTarget !== v.spec?.lateralM && v.spec) v.lateralTarget = v.spec.lateralM;
    }
  }

  position(v: VehicleState): { p: LngLat; heading: number } {
    const g = this.route.get(v.cw).at(v.ch, v.lateral);
    return { p: g.p, heading: g.heading };
  }

  /** NB-equivalent chainage (for SB vehicles, projected) used for zones and rulers. */
  nbChainage(v: VehicleState): number {
    return v.cw === 'NB' ? v.ch : this.route.NB.project(this.position(v).p).ch;
  }

  /** Synthetic GPS: Gauss-Markov position error (sigma ~1.5 m, tau 20 s), speed/heading noise, HDOP. */
  gps(v: VehicleState, rng: Rng) {
    const k = Math.exp(-1 / 20);
    v.gpsErr = [v.gpsErr[0] * k + rng.gauss(0, 1.5 * Math.sqrt(1 - k * k)), v.gpsErr[1] * k + rng.gauss(0, 1.5 * Math.sqrt(1 - k * k))];
    const { p, heading } = this.position(v);
    const lat = p[1] + v.gpsErr[1] / 110540;
    const lon = p[0] + v.gpsErr[0] / (111320 * Math.cos((p[1] * Math.PI) / 180));
    const kmh = Math.max(0, v.v * 3.6 + rng.gauss(0, v.v < 0.5 ? 0.25 : 0.4));
    const hdg = v.v < 0.5 ? (heading + rng.gauss(0, 40) + 360) % 360 : (heading + rng.gauss(0, 1.2) + 360) % 360;
    const hdop = Math.max(0.7, rng.gauss(0.95, 0.12));
    return { lat, lon, kmh, hdg, hdop, valid: true };
  }
}
