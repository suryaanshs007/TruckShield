// The 120 s product video as data: video time (s) -> segment, scenario time, camera shot, functional labels.
// No narration, captions or explainer slides: the presenter explains live. On screen are only labels,
// measurements, source chips and the time-remap state.
// Split follows the supplied brief: 0-20 s problem, 20-90 s solution working, 90-120 s impact (matched comparison, then the incident closing).
// Every remap of scenario time (pause, slow motion, skip, fast) is shown on screen by the director.
import type { Shot } from '../observer/camera';

export type SegKind = 'stage' | 'problem' | 'compare';
export type Act = 'PROBLEM' | 'SOLUTION WORKING' | 'IMPACT';

export interface Seg {
  id: string;
  act: Act;
  kind: SegKind;
  v0: number;
  v1: number;
  /** short functional label (what view this is), never an explanation */
  kicker: string;
  /** scenario seconds (relative to run epoch) at segment start/end; equal = paused */
  s0?: number;
  s1?: number;
  shot?: Shot;
  transMs?: number;
  callouts?: boolean;
  phone?: { rx: string; scale: number; x: number; y: number } | null;
  receiver?: string;
  patrol?: boolean;
  skipNote?: string;
}

export interface RunFacts {
  aDistM: number; bDistM: number; rangeM: number; aRxS: number; aRxDistM: number; aRelayS: number; bRxS: number; bRxDistM: number;
  bWarnDistM: number; bSpeedKmh: number; uploadS: number; heldS: number; ackS: number | null; alertS: number | null;
}

/** Facts are accepted so segment boundaries can follow the run; the hero run uses fixed times. */
export function buildTimeline(_f: RunFacts): Seg[] {
  return [
    {
      id: 'open', act: 'PROBLEM', kind: 'stage', v0: 0, v1: 7, s0: 14, s1: 21, shot: { kind: 'overview', zoomBias: -0.25 }, transMs: 0,
      kicker: 'NH48 · Nelamangala to Dobbaspet · 21:40 IST',
    },
    {
      id: 'problem', act: 'PROBLEM', kind: 'problem', v0: 7, v1: 20,
      kicker: 'Without warning',
    },
    {
      id: 'stop', act: 'SOLUTION WORKING', kind: 'stage', v0: 20, v1: 30, s0: 36, s1: 46, shot: { kind: 'truck', orbitDeg: -38 }, transMs: 2600, callouts: true,
      kicker: 'Truck unit · local firmware',
    },
    {
      id: 'reveal', act: 'SOLUTION WORKING', kind: 'stage', v0: 30, v1: 40, s0: 44.95, s1: 44.95, shot: { kind: 'reveal' }, transMs: 3200,
      kicker: 'Paused just before the first broadcast',
    },
    {
      id: 'relay', act: 'SOLUTION WORKING', kind: 'stage', v0: 40, v1: 55, s0: 44.95, s1: 47.95, shot: { kind: 'reveal', zoomBias: 0.15 }, transMs: 1500,
      kicker: 'Range-limited packet delivery',
    },
    {
      id: 'carb', act: 'SOLUTION WORKING', kind: 'stage', v0: 55, v1: 75, s0: 46.4, s1: 66.4, shot: { kind: 'driver', id: 'CAR-B' }, transMs: 1800,
      phone: { rx: 'CAR-B', scale: 0.86, x: 1450, y: 150 }, receiver: 'CAR-B',
      kicker: 'Car B · driver view',
    },
    {
      id: 'mule', act: 'SOLUTION WORKING', kind: 'stage', v0: 75, v1: 90, s0: 172, s1: 202, shot: { kind: 'corridor', pitch: 46, range: [-650, 1650] }, transMs: 1800,
      phone: { rx: 'CAR-A', scale: 0.6, x: 40, y: 312 }, patrol: true, skipNote: 'Skipped T+66 s to T+172 s · both cars pass the truck safely',
      kicker: 'Car A leaves the dead zone',
    },
    {
      id: 'compare', act: 'IMPACT', kind: 'compare', v0: 90, v1: 110,
      kicker: 'Matched comparison · kinematic model',
    },
    {
      id: 'clear', act: 'IMPACT', kind: 'stage', v0: 110, v1: 120, s0: 238, s1: 258, shot: { kind: 'truck', orbitDeg: 24 }, transMs: 0,
      patrol: true, skipNote: 'Skipped T+202 s to T+238 s',
      kicker: 'Truck cleared · Car B uploads',
    },
  ];
}

export const DURATION = 120;

export function segAt(segs: Seg[], vt: number): Seg {
  for (const s of segs) if (vt >= s.v0 && vt < s.v1) return s;
  return segs[segs.length - 1];
}

/** scenario seconds for video time vt inside a stage segment */
export function scenarioS(seg: Seg, vt: number): number {
  if (seg.s0 === undefined || seg.s1 === undefined) return 0;
  const k = Math.max(0, Math.min(1, (vt - seg.v0) / (seg.v1 - seg.v0)));
  return seg.s0 + (seg.s1 - seg.s0) * k;
}

export function rateLabel(seg: Seg): string {
  if (seg.s0 === undefined || seg.s1 === undefined) return '';
  const r = (seg.s1 - seg.s0) / (seg.v1 - seg.v0);
  if (r === 0) return 'PAUSED';
  if (Math.abs(r - 1) < 0.01) return '1× real time';
  if (r < 1) return `${r.toFixed(1)}× slow motion`;
  return `${r.toFixed(0)}× speed`;
}

/** Inverse map: the first video time at which scenario second s is shown (forward segments only). */
export function videoTimeOf(segs: Seg[], s: number): number | null {
  for (const g of segs) {
    if (g.kind !== 'stage' || g.s0 === undefined || g.s1 === undefined || g.s1 <= g.s0) continue;
    if (s >= g.s0 && s < g.s1) return g.v0 + ((s - g.s0) / (g.s1 - g.s0)) * (g.v1 - g.v0);
  }
  return null;
}
