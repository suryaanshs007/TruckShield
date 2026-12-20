// Camera shots. Each shot is a function of the current poses so it tracks moving vehicles; switching
// shots blends the previous camera into the next over a duration driven by an explicit progress
// value (wall clock in the observer, video time in capture), so transitions are reproducible.
import type { Map as MLMap } from 'maplibre-gl';
import type { Route } from '@shared/route';
import type { VehiclePose } from '../lib/feed';
import { haversine, zoomFor } from '../lib/geo';

export type ShotKind = 'overview' | 'reveal' | 'truck' | 'chase' | 'driver' | 'corridor' | 'free';
export interface Shot { kind: ShotKind; id?: string; orbitDeg?: number; zoomBias?: number; pitch?: number; bearingBias?: number; /** wide shots: chainage window relative to the truck [from, to] in metres */ range?: [number, number] }
export interface Cam { center: [number, number]; zoom: number; pitch: number; bearing: number }

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const lerpAng = (a: number, b: number, f: number) => { const d = ((b - a + 540) % 360) - 180; return a + d * f; };

export interface Focus { truckId?: string; relayId?: string; targetId?: string }

export interface Pad { top: number; bottom: number; left: number; right: number }
export const NOPAD: Pad = { top: 0, bottom: 0, left: 0, right: 0 };

export function shotCamera(map: MLMap, route: Route, shot: Shot, poses: VehiclePose[], focus: Focus, pad: Pad = NOPAD): Cam | null {
  const W = (map.getCanvas().clientWidth || 1600) - pad.left - pad.right, H = (map.getCanvas().clientHeight || 900) - pad.top - pad.bottom;
  const by = (id?: string) => (id ? poses.find((p) => p.id === id) : undefined);
  const truck = by(focus.truckId) ?? poses.find((p) => p.r === 'truck');
  const target = by(focus.targetId) ?? poses.find((p) => p.r === 'receiver');
  if (!truck) return null;
  const c = route.get(truck.cw);
  switch (shot.kind) {
    case 'overview':
    case 'reveal':
    case 'corridor': {
      // frame the stretch from the furthest equipped receiver behind the truck to just past the truck
      const behind = shot.kind === 'corridor' ? 5200 : shot.kind === 'reveal' ? 3300 : Math.max(1400, target ? truck.ch - target.ch + 450 : 2600);
      const from = shot.range ? truck.ch + shot.range[0] : truck.ch - behind, to = shot.range ? truck.ch + shot.range[1] : truck.ch + (shot.kind === 'corridor' ? 1500 : 420);
      const mid = c.at((from + to) / 2);
      const span = to - from;
      const pitch = shot.pitch ?? (shot.kind === 'corridor' ? 38 : 50);
      const bearing = mid.heading - 58 + (shot.bearingBias ?? 0);
      // road runs diagonally; its on-screen extent is roughly span * (|sin| along width, foreshortened along height)
      const ang = (58 * Math.PI) / 180;
      const needW = (span * Math.sin(ang)) / (W * 0.78);
      const needH = (span * Math.cos(ang) * Math.cos((pitch * Math.PI) / 180)) / (H * 0.62);
      const z = zoomFor(mid.p[1], Math.max(needW, needH)) + (shot.zoomBias ?? 0);
      return { center: mid.p, zoom: z, pitch, bearing };
    }
    case 'truck': {
      const orbit = shot.orbitDeg ?? -35;
      return { center: [truck.lon, truck.lat], zoom: 22.15 + (shot.zoomBias ?? 0), pitch: shot.pitch ?? 63, bearing: truck.h + orbit };
    }
    case 'chase': {
      const v = by(shot.id) ?? target;
      if (!v) return null;
      const cv = route.get(v.cw);
      const ahead = cv.at(v.ch + 16, v.lo ?? 0);
      return { center: ahead.p, zoom: 20.6 + (shot.zoomBias ?? 0), pitch: shot.pitch ?? 72, bearing: v.h + (shot.bearingBias ?? 0) };
    }
    case 'driver': {
      const v = by(shot.id) ?? target;
      if (!v) return null;
      const cv = route.get(v.cw);
      const eye = cv.at(v.ch + 0.2, (v.lo ?? 0) - 0.36);
      const look = cv.at(v.ch + 140, (v.lo ?? 0) - 0.8);
      const o = map.calculateCameraOptionsFromTo(eye.p as any, 1.25, look.p as any, 0.6);
      const center = o.center as any;
      return { center: (Array.isArray(center) ? [center[0], center[1]] : [center.lng, center.lat]) as [number, number], zoom: o.zoom ?? 21, pitch: o.pitch ?? 85, bearing: o.bearing ?? v.h };
    }
    default:
      return null;
  }
}

export class CameraDirector {
  private from: Cam | null = null;
  private shot: Shot = { kind: 'overview' };
  private progress = 1;
  private durMs = 1600;
  padding: Pad = NOPAD;
  constructor(private map: MLMap, private route: Route) {}

  current() { return this.shot; }
  /** Start a transition from the camera as it is now. */
  go(shot: Shot, durMs = 1800) {
    const c = this.map.getCenter();
    this.from = { center: [c.lng, c.lat], zoom: this.map.getZoom(), pitch: this.map.getPitch(), bearing: this.map.getBearing() };
    this.shot = shot;
    this.durMs = durMs;
    this.progress = durMs > 0 ? 0 : 1;
  }
  /** Advance by dtMs (observer) or set absolute progress (capture). */
  step(dtMs: number) { this.progress = Math.min(1, this.progress + dtMs / this.durMs); }
  setProgress(p: number) { this.progress = Math.max(0, Math.min(1, p)); }
  setFrom(cam: Cam | null) { this.from = cam; }

  apply(poses: VehiclePose[], focus: Focus): Cam | null {
    if (this.shot.kind === 'free') return null;
    const pad = this.shot.kind === 'driver' ? NOPAD : this.padding;
    const target = shotCamera(this.map, this.route, this.shot, poses, focus, pad);
    if (!target) return null;
    let cam = target;
    if (this.from && this.progress < 1) {
      const k = ease(this.progress);
      // fly-out/fly-in: zoom dips in the middle of long moves so the viewer keeps orientation
      const dist = haversine(this.from.center, target.center);
      const dip = Math.min(2.2, Math.max(0, Math.log2(dist / 400 + 1) * 0.6));
      cam = {
        center: [lerp(this.from.center[0], target.center[0], k), lerp(this.from.center[1], target.center[1], k)],
        zoom: lerp(this.from.zoom, target.zoom, k) - dip * Math.sin(Math.PI * k),
        pitch: lerp(this.from.pitch, target.pitch, k),
        bearing: lerpAng(this.from.bearing, target.bearing, k),
      };
    }
    this.map.jumpTo({ center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, padding: pad });
    return cam;
  }
}
