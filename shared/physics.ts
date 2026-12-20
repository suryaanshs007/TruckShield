// Stopping physics (build.md 9.4). Every constant here is an ASSUMPTION documented in docs/ASSUMPTIONS.md.

export const G = 9.81;

export interface Assumptions {
  reactionS: number;          // perception-reaction time (s)
  mu: number;                 // tyre-road friction (0.7 dry, 0.4 wet)
  lowBeamVisibilityM: number; // distance at which an unlit truck is recognised on low beam (m)
  warnedTargetKmh: number;    // speed a warned driver chooses before the hazard (km/h)
  warnedDecel: number;        // comfortable deceleration used by a warned driver (m/s^2)
}

export const DEFAULT_ASSUMPTIONS: Assumptions = {
  reactionS: 1.5,
  mu: 0.7,
  lowBeamVisibilityM: 50,
  warnedTargetKmh: 40,
  warnedDecel: 2.0,
};

export const kmh = (v: number) => v / 3.6;
export const toKmh = (v: number) => v * 3.6;

export function reactionDistance(vMs: number, tr: number) { return vMs * tr; }
export function brakingDistance(vMs: number, mu: number) { return (vMs * vMs) / (2 * mu * G); }
export function stoppingDistance(vMs: number, tr: number, mu: number) {
  return reactionDistance(vMs, tr) + brakingDistance(vMs, mu);
}
/** Impact speed (m/s) when the obstruction is detected `detectionM` ahead (build.md formula). */
export function impactSpeed(vMs: number, detectionM: number, tr: number, mu: number) {
  const brakeRoom = Math.max(0, detectionM - vMs * tr);
  return Math.sqrt(Math.max(0, vMs * vMs - 2 * mu * G * brakeRoom));
}

export interface Outcome {
  label: string;
  initialSpeedMs: number;       // speed at initial notification / upstream approach (m/s)
  detectionM: number;           // distance to obstruction when the driver first knows about it (m)
  leadTimeGainedS: number;      // (detectionM - lowBeamVisibilityM) / v0 (s gained vs low-beam sighting)
  slowdownStartM: number | null; // distance to obstruction where warned service braking begins (m)
  slowdownEndM: number | null;   // distance to obstruction where warned driver finishes slowing to target (m)
  slowdownDistM: number;        // service braking distance before sighting (m; 0 for unwarned)
  speedAtSightingMs: number;    // speed when the truck becomes visible at lowBeamVisibilityM (m/s)
  emergencyBrakeStartM: number; // distance to obstruction where emergency braking starts (m)
  reactionM: number;            // reaction distance at sighting (m)
  brakingM: number;             // full emergency braking distance from speedAtSightingMs (m)
  stoppingM: number;            // reactionM + brakingM from sighting (m)
  impactMs: number;             // 0 when stopped in time
  marginM: number;              // remaining clearance when stopped (0 if impact)
  timeToObstructionS: number;   // constant-speed time from first knowledge (detectionM / v0)
  actualTimeFromNoticeS: number; // kinematic elapsed time from first knowledge to impact or full stop (s)
}

/** Baseline: driver only learns of the truck when it enters low-beam visibility. */
export function unwarned(v0: number, a: Assumptions = DEFAULT_ASSUMPTIONS): Outcome {
  const d = a.lowBeamVisibilityM;
  const r = reactionDistance(v0, a.reactionS);
  const b = brakingDistance(v0, a.mu);
  const imp = impactSpeed(v0, d, a.reactionS, a.mu);
  const emBrakeStartM = Math.max(0, d - r);
  const emBrakeTimeS = d <= r ? 0 : (v0 - imp) / (a.mu * G);
  const reactTimeToImpactS = d <= r ? d / v0 : a.reactionS;
  return {
    label: 'No warning',
    initialSpeedMs: v0,
    detectionM: d,
    leadTimeGainedS: 0,
    slowdownStartM: null,
    slowdownEndM: null,
    slowdownDistM: 0,
    speedAtSightingMs: v0,
    emergencyBrakeStartM: emBrakeStartM,
    reactionM: r,
    brakingM: b,
    stoppingM: r + b,
    impactMs: imp,
    marginM: imp > 0 ? 0 : d - (r + b),
    timeToObstructionS: d / v0,
    actualTimeFromNoticeS: reactTimeToImpactS + emBrakeTimeS,
  };
}

/**
 * Warned: driver receives the warning `receiptM` ahead, reacts after t_r, slows comfortably to the target
 * speed, then still has to see and stop for the truck at low-beam visibility (strobe not credited).
 */
export function warned(v0: number, receiptM: number, a: Assumptions = DEFAULT_ASSUMPTIONS): Outcome {
  const d = a.lowBeamVisibilityM;
  const vt = Math.min(v0, kmh(a.warnedTargetKmh));
  const reactM = v0 * a.reactionS;
  const fullSlowM = (v0 * v0 - vt * vt) / (2 * a.warnedDecel);
  const availBeforeSight = Math.max(0, receiptM - d - reactM);
  const reachedBeforeSight = receiptM >= d && fullSlowM <= availBeforeSight;

  let vs = v0;
  let slowdownStartM: number | null = null;
  let slowdownEndM: number | null = null;
  let slowdownDistM = 0;
  let preSightTimeS = 0;

  if (receiptM <= d) {
    // Warning arrives at or inside sighting distance: equivalent to unwarned from d
    vs = v0;
    preSightTimeS = 0;
  } else if (availBeforeSight <= 0) {
    // Warning arrives < reaction distance before sighting: still reacting at v0 when reaching d
    vs = v0;
    preSightTimeS = (receiptM - d) / v0;
  } else if (reachedBeforeSight) {
    vs = vt;
    slowdownStartM = receiptM - reactM;
    slowdownEndM = slowdownStartM - fullSlowM;
    slowdownDistM = fullSlowM;
    const tDecel = (v0 - vt) / a.warnedDecel;
    const cruiseM = slowdownEndM - d;
    preSightTimeS = a.reactionS + tDecel + (vt > 0 ? cruiseM / vt : 0);
  } else {
    vs = Math.sqrt(Math.max(vt * vt, v0 * v0 - 2 * a.warnedDecel * availBeforeSight));
    slowdownStartM = receiptM - reactM;
    slowdownEndM = d;
    slowdownDistM = availBeforeSight;
    const tDecel = (v0 - vs) / a.warnedDecel;
    preSightTimeS = a.reactionS + tDecel;
  }

  const r = reactionDistance(vs, a.reactionS);
  const b = brakingDistance(vs, a.mu);
  const imp = impactSpeed(vs, d, a.reactionS, a.mu);
  const emBrakeStartM = Math.max(0, d - r);
  const emBrakeTimeS = d <= r ? 0 : (vs - imp) / (a.mu * G);
  const sightReactTimeS = d <= r ? (vs > 0 ? d / vs : 0) : a.reactionS;

  return {
    label: 'With relayed warning',
    initialSpeedMs: v0,
    detectionM: receiptM,
    leadTimeGainedS: Math.max(0, (receiptM - d) / v0),
    slowdownStartM,
    slowdownEndM,
    slowdownDistM,
    speedAtSightingMs: vs,
    emergencyBrakeStartM: emBrakeStartM,
    reactionM: r,
    brakingM: b,
    stoppingM: r + b,
    impactMs: imp,
    marginM: imp > 0 ? 0 : d - (r + b),
    timeToObstructionS: receiptM / v0,
    actualTimeFromNoticeS: preSightTimeS + sightReactTimeS + emBrakeTimeS,
  };
}

/** Actual elapsed time from a shared upstream reference distance `refM` to impact or full stop. */
export function timeFromRef(out: Outcome, refM: number): number {
  const preCruiseM = Math.max(0, refM - out.detectionM);
  return preCruiseM / out.initialSpeedMs + out.actualTimeFromNoticeS;
}

export type MotionPhase = 'cruising' | 'reacting-alert' | 'slowing' | 'cruising-slow' | 'reacting' | 'braking' | 'stopped';

export interface TrajSample {
  x: number;        // metres travelled since trajectory start (windowStartM - gapM)
  gapM: number;     // metres from car front to truck rear
  v: number;        // m/s
  acc: number;      // m/s^2
  braking: boolean;
  reacting: boolean;
  phase: MotionPhase;
  totalT: number;   // elapsed seconds since shared upstream reference refM
}

interface PhaseSeg {
  t0: number;
  x0: number;
  v0: number;
  acc: number;
  dur: number;
  phase: MotionPhase;
}

/**
 * Full-journey piecewise kinematic trajectory from `refM` down to the truck (gap = 0),
 * consistent with `unwarned()` and `warned()`.
 */
function buildFullPhases(v0: number, receiptM: number, refM: number, a: Assumptions, isWarned: boolean): PhaseSeg[] {
  const segs: PhaseSeg[] = [];
  const d = a.lowBeamVisibilityM;
  const xSight = refM - d;
  let t = 0, x = 0, v = v0;

  const pushConst = (dist: number, phase: MotionPhase) => {
    if (dist <= 1e-9 || v <= 1e-9) return;
    const dur = dist / v;
    segs.push({ t0: t, x0: x, v0: v, acc: 0, dur, phase });
    t += dur;
    x += dist;
  };
  const pushAccel = (acc: number, vEnd: number, phase: MotionPhase) => {
    if (Math.abs(acc) < 1e-9) return;
    const dur = Math.max(0, (vEnd - v) / acc);
    if (dur <= 1e-9) return;
    const dist = v * dur + 0.5 * acc * dur * dur;
    segs.push({ t0: t, x0: x, v0: v, acc, dur, phase });
    t += dur;
    x += dist;
    v = vEnd;
  };

  if (!isWarned || receiptM <= d) {
    // Cruise at v0 until low-beam sighting at d
    pushConst(Math.max(0, xSight - x), 'cruising');
  } else {
    const xKnow = Math.max(0, refM - receiptM);
    pushConst(Math.max(0, xKnow - x), 'cruising');
    const reactDist = v * a.reactionS;
    if (x + reactDist >= xSight) {
      pushConst(Math.max(0, xSight - x), 'reacting-alert');
    } else {
      pushConst(reactDist, 'reacting-alert');
      const vt = Math.min(v0, kmh(a.warnedTargetKmh));
      const fullSlowM = (v * v - vt * vt) / (2 * a.warnedDecel);
      const avail = Math.max(0, xSight - x);
      if (fullSlowM <= avail) {
        pushAccel(-a.warnedDecel, vt, 'slowing');
        pushConst(Math.max(0, xSight - x), 'cruising-slow');
      } else {
        const vs = Math.sqrt(Math.max(vt * vt, v * v - 2 * a.warnedDecel * avail));
        pushAccel(-a.warnedDecel, vs, 'slowing');
      }
    }
  }

  // At low-beam sighting (xSight): react for t_r, then emergency brake at -mu*g to 0
  pushConst(v * a.reactionS, 'reacting');
  pushAccel(-a.mu * G, 0, 'braking');
  segs.push({ t0: t, x0: x, v0: 0, acc: 0, dur: Infinity, phase: 'stopped' });
  return segs;
}

function evalPhases(segs: PhaseSeg[], t: number, refM: number): TrajSample {
  let ph = segs[0];
  for (const s of segs) {
    if (t >= s.t0) ph = s;
    else break;
  }
  const dt = Math.max(0, Math.min(t - ph.t0, ph.dur));
  const xFull = ph.x0 + ph.v0 * dt + 0.5 * ph.acc * dt * dt;
  const v = Math.max(0, ph.v0 + ph.acc * dt);
  return {
    x: xFull,
    gapM: refM - xFull,
    v,
    acc: ph.acc,
    braking: ph.acc < 0 && v > 0,
    reacting: ph.phase === 'reacting' || ph.phase === 'reacting-alert',
    phase: ph.phase,
    totalT: t,
  };
}

/** Find exact time when full trajectory reaches `xTarget` (monotone x(t)). */
function timeAtX(segs: PhaseSeg[], xTarget: number): number {
  if (xTarget <= 0) return 0;
  for (const s of segs) {
    const xEnd = isFinite(s.dur) ? s.x0 + s.v0 * s.dur + 0.5 * s.acc * s.dur * s.dur : s.x0;
    if (xTarget <= xEnd + 1e-9) {
      const dx = Math.max(0, xTarget - s.x0);
      if (Math.abs(s.acc) < 1e-9) return s.v0 > 0 ? s.t0 + dx / s.v0 : s.t0;
      const disc = Math.max(0, s.v0 * s.v0 + 2 * s.acc * dx);
      const dt = (-s.v0 + Math.sqrt(disc)) / s.acc;
      return s.t0 + Math.max(0, dt);
    }
  }
  return segs[segs.length - 1].t0;
}

/**
 * Windowed kinematic trajectory synchronized at spatial gate `windowStartM` before the truck (t = 0 -> gap = windowStartM),
 * derived from the exact full-journey trajectory starting at `max(windowStartM, receiptM)`.
 */
export function windowedTrajectory(
  v0: number,
  receiptM: number,
  windowStartM: number,
  a: Assumptions,
  isWarned: boolean,
) {
  const refM = Math.max(windowStartM, receiptM);
  const segs = buildFullPhases(v0, receiptM, refM, a, isWarned);
  const xGate = refM - windowStartM;
  const tGate = timeAtX(segs, xGate);
  const gateSample = evalPhases(segs, tGate, refM);
  const sample = (t: number): TrajSample => {
    const s = evalPhases(segs, tGate + Math.max(0, t), refM);
    return { ...s, x: s.x - xGate };
  };
  return { sample, tGate, entrySpeedMs: gateSample.v, refM };
}

/** Backwards-compatible kinematic trajectory helper for animations starting at `startGapM`. */
export function trajectory(v0: number, knowAtM: number, startGapM: number, a: Assumptions, isWarned: boolean) {
  const w = windowedTrajectory(v0, knowAtM, startGapM, a, isWarned);
  return (t: number) => w.sample(t);
}
