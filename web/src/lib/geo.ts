import { Route, haversine, type LngLat, type RouteJson } from '@shared/route';

let _route: Promise<Route> | null = null;
export function loadRoute(): Promise<Route> {
  return (_route ??= fetch('/data/route.json').then((r) => r.json() as Promise<RouteJson>).then((j) => new Route(j)));
}
export { haversine };
export type { LngLat };

/** Web-Mercator metres per CSS pixel at zoom z (512 px tiles). */
export const mpp = (lat: number, z: number) => (2 * Math.PI * 6378137 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z);
export const zoomFor = (lat: number, metresPerPx: number) => Math.log2((2 * Math.PI * 6378137 * Math.cos((lat * Math.PI) / 180)) / (512 * metresPerPx));

export function fmtDist(m: number) {
  if (!isFinite(m)) return '—';
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
}
export function fmtClock(tMs: number) {
  // scenario clock is shown in IST (UTC+5:30)
  const d = new Date(tMs + 5.5 * 3600e3);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
export const fmtS = (s: number) => `${s < 0 ? '−' : '+'}${Math.abs(s).toFixed(1)} s`;
