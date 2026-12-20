// Road surface and markings generated from the real OSM carriageway geometry.
// Cross-section (lateral offsets from the OSM centreline, + right of travel; India drives on the left):
//   verge -9.5..-6.6 · paved left shoulder -6.6..-3.65 · two 3.5 m lanes -3.65..3.65 · median-side strip · kerb.
import * as THREE from 'three';
import type { Carriage, Route } from '@shared/route';

const D = Math.PI / 180;
export type ToXY = (lon: number, lat: number) => [number, number];

export function ribbon(c: Carriage, a: number, b: number, l0: number, l1: number, z: number, toXY: ToXY, dash?: [number, number], step = 6): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const pushPair = (ch: number) => {
    const { p, heading } = c.at(ch);
    const h = heading * D;
    const rx = Math.cos(h), ry = -Math.sin(h); // right of travel in (east, north)
    const [x, y] = toXY(p[0], p[1]);
    pos.push(x + rx * l0, y + ry * l0, z, x + rx * l1, y + ry * l1, z);
  };
  const strip = (from: number, to: number, st: number) => {
    const base = pos.length / 3;
    let n = 0;
    for (let ch = from; ch < to; ch += st) { pushPair(ch); n++; }
    pushPair(to); n++;
    for (let i = 0; i < n - 1; i++) { const k = base + i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  };
  if (!dash) strip(a, b, step);
  else for (let ch = a; ch < b; ch += dash[0] + dash[1]) strip(ch, Math.min(b, ch + dash[0]), dash[0]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const n = new Float32Array((pos.length / 3) * 3);
  for (let i = 0; i < n.length; i += 3) n[i + 2] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return g;
}

export const ROAD_MATS = () => ({
  asphalt: new THREE.MeshStandardMaterial({ color: 0x2c2e31, roughness: 0.93, metalness: 0, side: THREE.DoubleSide }),
  shoulder: new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.97, side: THREE.DoubleSide }),
  verge: new THREE.MeshStandardMaterial({ color: 0x1f2120, roughness: 1, side: THREE.DoubleSide }),
  paint: new THREE.MeshStandardMaterial({ color: 0xe9e2cf, roughness: 0.45, emissive: 0xe9e2cf, emissiveIntensity: 0.05, side: THREE.DoubleSide }),
  kerb: new THREE.MeshStandardMaterial({ color: 0x8d8778, roughness: 0.8, side: THREE.DoubleSide }),
  stud: new THREE.MeshStandardMaterial({ color: 0xd49a2e, roughness: 0.3, emissive: 0xd49a2e, emissiveIntensity: 0.25, side: THREE.DoubleSide }),
});

export function buildRoadMeshes(route: Route, toXY: ToXY, range?: { NB: [number, number]; SB: [number, number] }): THREE.Mesh[] {
  const m = ROAD_MATS();
  const out: THREE.Mesh[] = [];
  for (const cw of ['NB', 'SB'] as const) {
    const c = route.get(cw);
    const [a, b] = range ? range[cw] : cw === 'NB' ? [2500, 16500] : [c.length - 16500, c.length - 2500];
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, order = 0) => { const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = order; mesh.matrixAutoUpdate = false; out.push(mesh); };
    add(ribbon(c, a, b, -9.5, -6.6, 0.012, toXY), m.verge);
    add(ribbon(c, a, b, -6.6, -3.65, 0.02, toXY), m.shoulder);
    add(ribbon(c, a, b, -3.65, 3.65, 0.022, toXY), m.asphalt);
    add(ribbon(c, a, b, 3.65, 4.3, 0.02, toXY), m.shoulder);
    add(ribbon(c, a, b, 4.3, 4.55, 0.16, toXY), m.kerb);
    add(ribbon(c, a, b, -3.6, -3.45, 0.03, toXY), m.paint, 2);
    add(ribbon(c, a, b, 3.45, 3.6, 0.03, toXY), m.paint, 2);
    add(ribbon(c, a, b, -0.075, 0.075, 0.03, toXY, [3, 4.5]), m.paint, 2);
    add(ribbon(c, a, b, 3.68, 3.8, 0.035, toXY, [0.2, 17.8]), m.stud, 3);
  }
  return out;
}
