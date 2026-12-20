// Per-frame SVG annotations. Every line drawn here is driven by recorded/live radio events
// (obs/radio/*) and firmware observations; nothing is animated from the scenario script.
import * as THREE from 'three';
import type { Route } from '@shared/route';
import type { SceneLayer } from '../three/layer';
import type { VehiclePose } from '../lib/feed';
import type { SimView } from '../lib/state';
import { strobeName } from '../lib/state';
import { fmtDist, haversine } from '../lib/geo';
import type { Focus, ShotKind } from './camera';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export interface OverlayOpts {
  shot: ShotKind;
  t: number;
  poses: VehiclePose[];
  view: SimView;
  focus: Focus;
  layer: SceneLayer;
  route: Route;
  width: number;
  height: number;
  rangeM: number;
  showRuler: boolean;
  callouts: boolean;
  arcs: boolean;
  tags: boolean;
}

let places: { name: string; kind: string; lon: number; lat: number }[] = [];
fetch('/data/context.geojson').then((r) => r.json()).then((g) => {
  places = g.features.filter((f: any) => f.properties.class === 'place' && f.properties.name)
    .map((f: any) => ({ name: f.properties.name, kind: f.properties.kind, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
}).catch(() => {});

export function drawOverlay(o: OverlayOpts): string {
  const { layer, poses, view, t } = o;
  const out: string[] = [];
  const P = (p: VehiclePose, z = 0) => {
    const [x, y] = layer.toScene(p.lon, p.lat);
    return layer.project(new THREE.Vector3(x, y, z));
  };
  const ground = (lon: number, lat: number) => {
    const [x, y] = layer.toScene(lon, lat);
    return layer.project(new THREE.Vector3(x, y, 0));
  };
  const byId = new Map(poses.map((p) => [p.id, p]));
  const truck = byId.get(o.focus.truckId ?? 'TRUCK-01') ?? poses.find((p) => p.r === 'truck');
  const wide = o.shot === 'overview' || o.shot === 'reveal' || o.shot === 'corridor';
  const inView = (q: { x: number; y: number; visible: boolean }) => q.visible && q.x > -200 && q.x < o.width + 200 && q.y > -200 && q.y < o.height + 200;

  // ---- range ring (modelled radio range around the truck) ----------------------------------------
  if (wide && truck) {
    const pts: string[] = [];
    let ok = true;
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * Math.PI * 2;
      const dLat = (o.rangeM * Math.cos(a)) / 110540, dLon = (o.rangeM * Math.sin(a)) / (111320 * Math.cos((truck.lat * Math.PI) / 180));
      const q = ground(truck.lon + dLon, truck.lat + dLat);
      if (!q.visible) { ok = false; break; }
      pts.push(`${q.x.toFixed(1)},${q.y.toFixed(1)}`);
    }
    if (ok) {
      out.push(`<polyline points="${pts.join(' ')}" fill="rgba(125,140,154,0.05)" stroke="#7d8c9a" stroke-width="1.2" stroke-dasharray="5 5"/>`);
      // label where the ring crosses the road behind the truck
      const c = o.route.get(truck.cw);
      // label on the ring, off to the side of the road (perpendicular, away from traffic labels)
      const lp = c.at(truck.ch - o.rangeM * 0.72, -o.rangeM * 0.69);
      const q = ground(lp.p[0], lp.p[1]);
      if (inView(q)) out.push(tagBox(q.x - 90, q.y + 8, ['MODELLED RADIO RANGE', `${fmtDist(o.rangeM)} around the truck · simulated, not RF`], 'slate'));
    }
  }

  // ---- chainage ruler along the truck's carriageway --------------------------------------------
  if (wide && truck && o.showRuler) {
    const c = o.route.get(truck.cw);
    for (let k = 0; k <= 5; k++) {
      const ch = truck.ch - k * 500;
      if (ch < 0) break;
      const a = c.at(ch, 9), b = c.at(ch, 15);
      const qa = ground(a.p[0], a.p[1]), qb = ground(b.p[0], b.p[1]);
      if (!inView(qa)) continue;
      out.push(`<line x1="${qa.x}" y1="${qa.y}" x2="${qb.x}" y2="${qb.y}" stroke="#8f897c" stroke-width="${k % 2 ? 1 : 1.6}"/>`);
      if (k > 0 && k % 2 === 0) out.push(`<text x="${qb.x + 6}" y="${qb.y + 4}" class="ruler">${k / 2} km</text>`);
    }
  }

  // ---- place names (OSM) ---------------------------------------------------------------------------
  if (wide) {
    const used: { x: number; y: number }[] = [];
    for (const pl of places) {
      if (pl.kind === 'hamlet') continue;
      const q = ground(pl.lon, pl.lat);
      if (!inView(q) || q.y < 60) continue;
      if (used.some((u) => Math.abs(u.x - q.x) < 120 && Math.abs(u.y - q.y) < 24)) continue;
      used.push(q);
      out.push(`<text x="${q.x}" y="${q.y}" class="${pl.kind === 'town' ? 'place town' : 'place'}">${esc(pl.name)}</text>`);
    }
  }

  // ---- synthetic cellular dead zone (scenario input, drawn so viewers know it is modelled) ----------
  if (wide && truck && view.run?.cellZones?.length) {
    const nb = o.route.NB;
    for (const z of view.run.cellZones) {
      const pts: string[] = [];
      for (let ch = z.fromNbM; ch <= z.toNbM; ch += 60) {
        const q = ground(...(nb.at(ch, -22).p as [number, number]));
        if (q.visible) pts.push(`${q.x.toFixed(1)},${q.y.toFixed(1)}`);
      }
      if (pts.length > 1) {
        out.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="#d64a2c" stroke-opacity="0.45" stroke-width="3" stroke-dasharray="1 6" stroke-linecap="round"/>`);
        const lp = nb.at(Math.max(z.fromNbM + 200, truck.ch - 3000), -70);
        const q = ground(lp.p[0], lp.p[1]);
        if (inView(q)) out.push(chip(q.x - 160, q.y + 34, `NO CELLULAR COVERAGE · ${(z.fromNbM / 1000).toFixed(1)}–${(z.toNbM / 1000).toFixed(1)} km · modelled`, 'verm'));
      }
    }
  }

  // ---- radio: in-flight and recent deliveries (actual receipts), out-of-range attempts -------------
  if (o.arcs && o.shot !== 'driver') {
    for (const d of view.deliver) {
      if (t < d.txT || t > d.rxT + 3800) continue;
      const s = byId.get(d.from), r = byId.get(d.to);
      if (!s || !r) continue;
      const a = P(s, 3.5), b = P(r, 1.6);
      if (!a.visible || !b.visible) continue;
      const k = Math.max(0, Math.min(1, (t - d.txT) / Math.max(1, d.rxT - d.txT)));
      const fade = t > d.rxT ? 1 - (t - d.rxT) / 3800 : 1;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - Math.min(160, Math.hypot(b.x - a.x, b.y - a.y) * 0.28);
      const col = d.hop > 0 ? '#d49a2e' : '#ece6d6';
      const path = `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
      out.push(`<path d="${path}" fill="none" stroke="${col}" stroke-opacity="${(0.25 + 0.6 * fade).toFixed(2)}" stroke-width="${d.hop > 0 ? 2 : 1.5}" ${k < 1 ? 'stroke-dasharray="2 5"' : ''}/>`);
      if (k < 1) {
        const u = k, qx = (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * mx + u * u * b.x, qy = (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * my + u * u * b.y;
        out.push(`<circle cx="${qx}" cy="${qy}" r="4.5" fill="${col}"/>`);
      } else if (fade > 0.15) {
        out.push(`<circle cx="${b.x}" cy="${b.y}" r="${(6 + 10 * (1 - fade)).toFixed(1)}" fill="none" stroke="${col}" stroke-opacity="${fade.toFixed(2)}"/>`);
        const lx = 0.25 * a.x + 0.5 * mx + 0.25 * b.x, ly = 0.25 * a.y + 0.5 * my + 0.25 * b.y;
        out.push(`<g opacity="${fade.toFixed(2)}">${chip(lx, ly - 10, `${d.hop > 0 ? `RELAY hop ${d.hop}` : 'DIRECT'} · ${fmtDist(d.distAtTxM)} · ${Math.round(d.latencyMs)} ms`, d.hop > 0 ? 'amber' : 'ivory')}</g>`);
      }
    }
    for (const m of view.miss) {
      if (m.kind !== 'out-of-range' || t < m.t || t > m.t + 2600) continue;
      const s = byId.get(m.from), r = byId.get(m.to);
      if (!s || !r) continue;
      const a = P(s, 3.5), b = P(r, 1.6);
      if (!a.visible || !b.visible) continue;
      const frac = Math.min(1, o.rangeM / Math.max(1, m.distM ?? haversine([s.lon, s.lat], [r.lon, r.lat])));
      const ex = a.x + (b.x - a.x) * frac, ey = a.y + (b.y - a.y) * frac;
      const fade = 1 - (t - m.t) / 2600;
      out.push(`<g opacity="${fade.toFixed(2)}"><line x1="${a.x}" y1="${a.y}" x2="${ex}" y2="${ey}" stroke="#d64a2c" stroke-width="1.4" stroke-dasharray="3 4"/>` +
        `<path d="M${ex - 6},${ey - 6} L${ex + 6},${ey + 6} M${ex + 6},${ey - 6} L${ex - 6},${ey + 6}" stroke="#d64a2c" stroke-width="2"/>` +
        chip(ex + 10, ey + 18, `${m.to} ${fmtDist(m.distM ?? 0)} · OUT OF RANGE`, 'verm') + '</g>');
    }
  }

  // ---- vehicle tags --------------------------------------------------------------------------------
  if (o.tags) {
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    // trucks first so the hazard keeps its natural position; receivers are nudged around it
    const order = [...poses].sort((a, b) => (a.r === 'truck' ? -1 : 0) - (b.r === 'truck' ? -1 : 0));
    for (const p of order) {
      if (p.bg || !p.e) continue;
      const q = P(p, p.k === 'truck' ? 4 : 1.8);
      if (!inView(q)) continue;
      const dv = view.devices[p.id];
      const lines: string[] = [];
      let tone: 'ivory' | 'amber' | 'verm' | 'slate' = 'ivory';
      if (p.r === 'truck') {
        const st = dv?.state ?? 'MOVING';
        lines.push(`${p.id} · ${st}`);
        lines.push(`${p.v.toFixed(0)} km/h · strobe ${strobeName(dv?.strobe ?? 0)}`);
        tone = st === 'HAZARD' || st === 'PROVISIONAL' ? 'verm' : st === 'QUEUE' ? 'amber' : 'ivory';
      } else {
        const b = view.bridge[p.id];
        const fr = view.firstReceipt[p.id];
        lines.push(`${p.lb ?? p.id}`);
        const gap = truck && p.cw === truck.cw ? truck.ch - p.ch : NaN;
        lines.push(`${p.v.toFixed(0)} km/h${isFinite(gap) ? ` · ${gap >= 0 ? fmtDist(gap) + ' behind truck' : 'passed'}` : ''}`);
        if (b?.active) { lines.push(`WARNING ${b.active.state} · ${fmtDist(b.active.distM ?? 0)} · hop ${b.active.hop}`); tone = 'amber'; }
        else if (fr) lines.push(`first heard hop ${fr.hop} at ${fmtDist(fr.distM)}`);
        else lines.push('listening · nothing heard');
      }
      const lx = q.x + 26;
      let ly = q.y - 46;
      const tw = Math.max(...lines.map((l, i) => l.length * (i === 0 ? 7.2 : 6.5))) + 18, th = 10 + lines.length * 16;
      for (let k = 0; k < 6; k++) {
        const hit = placed.find((r) => lx < r.x + r.w + 6 && lx + tw + 6 > r.x && ly < r.y + r.h + 6 && ly + th + 6 > r.y);
        if (!hit) break;
        ly = hit.y + hit.h + 8;
      }
      placed.push({ x: lx, y: ly, w: tw, h: th });
      if (wide) out.push(`<circle cx="${q.x}" cy="${q.y}" r="5" fill="none" stroke="${tone === 'verm' ? '#d64a2c' : tone === 'amber' ? '#d49a2e' : '#ece6d6'}" stroke-width="1.6"/>`);
      out.push(`<line x1="${q.x}" y1="${q.y}" x2="${lx}" y2="${ly + 8}" stroke="#ece6d6" stroke-opacity="0.55"/>`);
      out.push(tagBox(lx, ly, lines, tone));
    }
  }

  // ---- hardware callouts (truck inspection) ---------------------------------------------------------
  if (o.callouts && truck) {
    const dv = view.devices[truck.id];
    const items: [string, string, string, number][] = [
      ['strobe', 'Amber strobe', `${strobeName(dv?.strobe ?? 0)} · set by firmware, not the script`, -1],
      ['antenna', 'LoRa 865 MHz whip', 'radio modelled: 1.5 km range, SF9 51 B', -1],
      ['gnss', 'GNSS antenna', '1 Hz fixes, HDOP gate ≤ 4', 1],
      ['ldr', 'Light sensor', `${view.run?.night ? 'night' : 'day'} → strobe intensity`, 1],
      ['controller', 'ESP32 + SX1276 + modem', `cell ${['DOWN', 'SMS', 'DATA'][view.cell[truck.id] ?? 2]} · queue held`, -1],
      ['button', 'Driver hazard button', 'manual breakdown override', 1],
    ];
    const tc = P(truck, 1.5);
    let li = 0, ri = 0;
    for (const [name, title, sub, side] of items) {
      const w = layer.anchorWorld(truck.id, name);
      if (!w) continue;
      const q = layer.project(w);
      if (!q.visible) continue;
      const bw = 250;
      const lx = side < 0 ? tc.x - 330 - bw : tc.x + 330;
      const ly = side < 0 ? tc.y - 250 + (li++) * 96 : tc.y - 210 + (ri++) * 96;
      const ex = side < 0 ? lx + bw : lx;
      out.push(`<circle cx="${q.x}" cy="${q.y}" r="3.5" fill="#ece6d6"/><path d="M${q.x},${q.y} L${ex},${ly + 14}" stroke="#ece6d6" stroke-opacity="0.6" fill="none"/>`);
      out.push(tagBox(lx, ly, [title.toUpperCase(), sub], name === 'strobe' && (dv?.strobe ?? 0) > 0 ? 'amber' : 'ivory', bw));
    }
  }

  // ---- road-level driver's view: restrained cockpit frame -------------------------------------------
  if (o.shot === 'driver') {
    const W = o.width, H = o.height;
    out.push(`<path d="M0,${H} L0,${H * 0.86} C${W * 0.25},${H * 0.8} ${W * 0.75},${H * 0.8} ${W},${H * 0.86} L${W},${H} Z" fill="#0c0d0f"/>`);
    out.push(`<path d="M0,${H * 0.86} C${W * 0.25},${H * 0.8} ${W * 0.75},${H * 0.8} ${W},${H * 0.86}" fill="none" stroke="#2c3034" stroke-width="1.5"/>`);
    out.push(`<path d="M0,0 L${W * 0.07},0 L${W * 0.015},${H * 0.86} L0,${H * 0.88} Z" fill="#0c0d0f"/><path d="M${W},0 L${W * 0.93},0 L${W * 0.985},${H * 0.86} L${W},${H * 0.88} Z" fill="#0c0d0f"/>`);
    out.push(`<path d="M${W * 0.07},0 L${W * 0.015},${H * 0.86} M${W * 0.93},0 L${W * 0.985},${H * 0.86}" stroke="#2c3034" stroke-width="1.5"/>`);
    // distance marker on the truck when it is in view
    if (truck) {
      const q = P(truck, 3.6);
      const me = poses.find((p) => p.id === o.focus.targetId);
      if (q.visible && me && q.y < H * 0.8 && q.x > 0 && q.x < W) {
        const d = haversine([me.lon, me.lat], [truck.lon, truck.lat]);
        out.push(`<line x1="${q.x}" y1="${q.y - 8}" x2="${q.x}" y2="${q.y - 46}" stroke="#ece6d6" stroke-opacity="0.6"/>`);
        out.push(chip(q.x - 60, q.y - 52, `stopped truck · ${fmtDist(d)}`, 'ivory'));
      }
    }
  }
  return out.join('');
}

function chip(x: number, y: number, text: string, tone: 'ivory' | 'amber' | 'verm' | 'slate') {
  const w = text.length * 6.6 + 14;
  const col = tone === 'amber' ? '#d49a2e' : tone === 'verm' ? '#d64a2c' : tone === 'slate' ? '#7d8c9a' : '#ece6d6';
  return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><rect x="0" y="-13" width="${w}" height="19" fill="rgba(17,19,21,0.88)" stroke="${col}" stroke-opacity="0.7"/><text x="7" y="0" class="chip" fill="${col}">${esc(text)}</text></g>`;
}

function tagBox(x: number, y: number, lines: string[], tone: 'ivory' | 'amber' | 'verm' | 'slate', minW = 0) {
  const w = Math.max(minW, Math.max(...lines.map((l, i) => l.length * (i === 0 ? 7.2 : 6.5))) + 18);
  const h = 10 + lines.length * 16;
  const col = tone === 'amber' ? '#d49a2e' : tone === 'verm' ? '#d64a2c' : tone === 'slate' ? '#7d8c9a' : '#ece6d6';
  let s = `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><rect x="0" y="0" width="${w}" height="${h}" fill="rgba(17,19,21,0.86)"/><rect x="0" y="0" width="2.5" height="${h}" fill="${col}"/>`;
  lines.forEach((l, i) => { s += `<text x="10" y="${18 + i * 16}" class="${i === 0 ? 'tag-h' : 'tag'}" ${i === 0 ? `fill="${col}"` : ''}>${esc(l)}</text>`; });
  return s + '</g>';
}
