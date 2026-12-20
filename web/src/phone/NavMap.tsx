// Heading-up navigation map drawn from the bundled OSM extract (no tiles, no key).
import { useEffect, useMemo, useState } from 'react';
import type { Route } from '@shared/route';

interface Ctx { features: { geometry: { type: string; coordinates: any }; properties: Record<string, string> }[] }
let ctxP: Promise<Ctx> | null = null;
const loadCtx = () => (ctxP ??= fetch('/data/context.geojson').then((r) => r.json()));

const KX = (lat0: number) => 111320 * Math.cos((lat0 * Math.PI) / 180);
const KY = 110540;

interface Props {
  route: Route;
  lon: number; lat: number; heading: number;
  cw: 'NB' | 'SB';
  ch: number;
  hazard?: { lon: number; lat: number; fresh: boolean };
  width: number; height: number;
  metresPerPx?: number;
}

export function NavMap({ route, lon, lat, heading, cw, ch, hazard, width, height, metresPerPx = 2.4 }: Props) {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  useEffect(() => { loadCtx().then(setCtx); }, []);
  const origin = useMemo(() => route.NB.at(10800).p, [route]);
  const kx = KX(origin[1]);
  const toM = (p: [number, number]) => [(p[0] - origin[0]) * kx, (p[1] - origin[1]) * KY] as const;

  const paths = useMemo(() => {
    if (!ctx) return null;
    const minor: string[] = [], major: string[] = [], water: string[] = [];
    for (const f of ctx.features) {
      const pr = f.properties;
      const g = f.geometry;
      if (g.type === 'LineString' && pr.class === 'road') {
        const d = 'M' + (g.coordinates as [number, number][]).map((c) => toM(c).map((v) => v.toFixed(1)).join(',')).join('L');
        (['primary', 'secondary', 'trunk_link', 'primary_link'].includes(pr.kind) ? major : minor).push(d);
      } else if (g.type === 'Polygon' && pr.kind === 'water') {
        water.push('M' + (g.coordinates[0] as [number, number][]).map((c) => toM(c).map((v) => v.toFixed(1)).join(',')).join('L') + 'Z');
      }
    }
    const nh = (['NB', 'SB'] as const).map((k) => 'M' + route.get(k).coords.map((c) => toM(c).map((v) => v.toFixed(1)).join(',')).join('L'));
    return { minor: minor.join(''), major: major.join(''), water: water.join(''), nb: nh[0], sb: nh[1] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, route]);

  const c = route.get(cw);
  const ahead = useMemo(() => {
    const pts: string[] = [];
    for (let d = 0; d <= 4000; d += 40) { const p = c.at(ch + d, 0).p; const m = toM(p); pts.push(`${m[0].toFixed(1)},${m[1].toFixed(1)}`); }
    return 'M' + pts.join('L');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cw, Math.round(ch / 20)]);

  const [mx, my] = toM([lon, lat]);
  const k = 1 / metresPerPx;
  const cx = width / 2, cy = height * 0.7;
  const tf = `translate(${cx},${cy}) rotate(${-heading}) scale(${k},${-k}) translate(${-mx},${-my})`;
  let hz: { x: number; y: number } | null = null;
  if (hazard) {
    const [hx, hy] = toM([hazard.lon, hazard.lat]);
    // same mapping as the SVG transform: scale(k,-k) then rotate(-heading)
    const sx = (hx - mx) * k, sy = -(hy - my) * k;
    const th = (-heading * Math.PI) / 180;
    hz = { x: cx + sx * Math.cos(th) - sy * Math.sin(th), y: cy + sx * Math.sin(th) + sy * Math.cos(th) };
  }
  const sw = (px: number) => px * metresPerPx;
  return (
    <svg width={width} height={height} style={{ display: 'block', background: '#16181b' }}>
      {paths && (
        <g transform={tf} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d={paths.water} fill="#1c2830" stroke="none" />
          <path d={paths.minor} stroke="#2b2f33" strokeWidth={sw(3)} />
          <path d={paths.major} stroke="#363b40" strokeWidth={sw(5)} />
          <path d={paths.sb} stroke="#4a4f55" strokeWidth={sw(7)} />
          <path d={paths.nb} stroke="#4a4f55" strokeWidth={sw(7)} />
          <path d={ahead} stroke="#7d8c9a" strokeWidth={sw(9)} />
          <path d={ahead} stroke="#a9b6c2" strokeWidth={sw(3)} />
        </g>
      )}
      {hz && hz.y > -20 && (
        <g transform={`translate(${hz.x},${hz.y})`}>
          <circle r={hazard!.fresh ? 18 : 12} fill={hazard!.fresh ? 'rgba(214,74,44,0.18)' : 'rgba(143,137,124,0.15)'} />
          <path d="M0,-11 L10,7 L-10,7 Z" fill={hazard!.fresh ? '#d64a2c' : '#8f897c'} stroke="#111315" strokeWidth="1.5" />
          <rect x="-1.1" y="-5" width="2.2" height="6" fill="#111315" />
          <rect x="-1.1" y="2.6" width="2.2" height="2.2" fill="#111315" />
        </g>
      )}
      <g transform={`translate(${cx},${cy})`}>
        <circle r="22" fill="rgba(169,182,194,0.12)" />
        <path d="M0,-13 L10,11 L0,5 L-10,11 Z" fill="#ece6d6" stroke="#111315" strokeWidth="1.5" />
      </g>
    </svg>
  );
}
