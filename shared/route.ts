// Directed-carriageway geometry for NH48 (OpenStreetMap, ODbL). Shared by simulator and web apps.
// Chainage = metres along a carriageway in its direction of travel.

export type LngLat = [number, number];
export type Carriageway = 'NB' | 'SB';

export interface SafeZone {
  id: string; name: string; type: 'fuel' | 'toll'; lon: number; lat: number; radiusM: number;
  carriageway: Carriageway; chainageNbM: number; lateralM: number; osm: string;
}

export interface RouteJson {
  name: string; source: string;
  carriageways: Record<Carriageway, { desc: string; coords: LngLat[]; chainageM: number[]; lengthM: number }>;
  safeZones: SafeZone[];
}

const R = 6371008.8;
const D = Math.PI / 180;

export function haversine(a: LngLat, b: LngLat): number {
  const p1 = a[1] * D, p2 = b[1] * D, dp = p2 - p1, dl = (b[0] - a[0]) * D;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function bearing(a: LngLat, b: LngLat): number {
  const p1 = a[1] * D, p2 = b[1] * D, dl = (b[0] - a[0]) * D;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / D) + 360) % 360;
}

export function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Offset a point to the right of `headingDeg` by `rightM` metres (negative = left). */
export function offsetRight(p: LngLat, headingDeg: number, rightM: number): LngLat {
  const h = (headingDeg + 90) * D;
  return [p[0] + (rightM * Math.sin(h)) / (111320 * Math.cos(p[1] * D)), p[1] + (rightM * Math.cos(h)) / 110540];
}

export class Carriage {
  readonly coords: LngLat[];
  readonly cum: number[];
  readonly length: number;
  constructor(readonly id: Carriageway, coords: LngLat[], cum: number[]) {
    this.coords = coords;
    this.cum = cum;
    this.length = cum[cum.length - 1];
  }

  private seg(ch: number): number {
    let lo = 0, hi = this.cum.length - 1;
    if (ch <= 0) return 0;
    if (ch >= this.length) return this.cum.length - 2;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.cum[m] <= ch) lo = m; else hi = m;
    }
    return lo;
  }

  /** Position, heading and curvature (1/m, + = right turn) at chainage, offset laterally (+ right). */
  at(ch: number, lateralM = 0): { p: LngLat; heading: number; curvature: number } {
    const i = this.seg(ch);
    const a = this.coords[i], b = this.coords[i + 1];
    const L = this.cum[i + 1] - this.cum[i] || 1;
    const t = Math.max(0, Math.min(1, (ch - this.cum[i]) / L));
    const p: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const h = this.headingAt(ch);
    const h2 = this.headingAt(ch + 30);
    let dh = h2 - h;
    if (dh > 180) dh -= 360;
    if (dh < -180) dh += 360;
    const curvature = (dh * D) / 30;
    return { p: lateralM ? offsetRight(p, h, lateralM) : p, heading: h, curvature };
  }

  /** Smoothed heading: bearing across +/-12 m so vertices do not snap the camera. */
  headingAt(ch: number): number {
    const a = this.rawPoint(Math.max(0, ch - 12)), b = this.rawPoint(Math.min(this.length, ch + 12));
    return bearing(a, b);
  }

  private rawPoint(ch: number): LngLat {
    const i = this.seg(ch);
    const a = this.coords[i], b = this.coords[i + 1];
    const L = this.cum[i + 1] - this.cum[i] || 1;
    const t = Math.max(0, Math.min(1, (ch - this.cum[i]) / L));
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Project a point: chainage and signed lateral (+ right of travel). */
  project(p: LngLat): { ch: number; lateral: number } {
    let best = { d: Infinity, ch: 0, lateral: 0 };
    const k = Math.cos(p[1] * D) * 111320, ky = 110540;
    for (let i = 0; i < this.coords.length - 1; i++) {
      const a = this.coords[i], b = this.coords[i + 1];
      const ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * k, by = (b[1] - p[1]) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
      const cx = ax + t * dx, cy = ay + t * dy, d = Math.hypot(cx, cy);
      if (d < best.d) {
        const cross = dx * (0 - ay) - dy * (0 - ax);
        best = { d, ch: this.cum[i] + t * Math.sqrt(L2), lateral: cross > 0 ? -d : d };
      }
    }
    return { ch: best.ch, lateral: best.lateral };
  }

  /** Polyline between two chainages (for drawing ranges, rulers). */
  slice(from: number, to: number, step = 25, lateralM = 0): LngLat[] {
    const out: LngLat[] = [];
    const a = Math.max(0, Math.min(from, to)), b = Math.min(this.length, Math.max(from, to));
    for (let c = a; c < b; c += step) out.push(this.at(c, lateralM).p);
    out.push(this.at(b, lateralM).p);
    return out;
  }
}

export class Route {
  readonly NB: Carriage;
  readonly SB: Carriage;
  readonly safeZones: SafeZone[];
  constructor(readonly json: RouteJson) {
    this.NB = new Carriage('NB', json.carriageways.NB.coords, json.carriageways.NB.chainageM);
    this.SB = new Carriage('SB', json.carriageways.SB.coords, json.carriageways.SB.chainageM);
    this.safeZones = json.safeZones;
  }
  get(c: Carriageway): Carriage { return c === 'NB' ? this.NB : this.SB; }
  /** NB chainage of a SB chainage at the same cross-section (approximate, via projection). */
  sbToNb(chSb: number): number { return this.NB.project(this.SB.at(chSb).p).ch; }
  nbToSb(chNb: number): number { return this.SB.project(this.NB.at(chNb).p).ch; }
}
