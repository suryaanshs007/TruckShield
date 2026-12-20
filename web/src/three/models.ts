// Original, procedurally authored vehicles. Model space: +X forward, +Y up, +Z right, origin on the
// ground at the centre of the footprint, metres. No external meshes or textures.
import * as THREE from 'three';

export const PAL = {
  graphite: 0x1b1e21,
  graphite2: 0x2a2e32,
  ivory: 0xe6dfcd,
  ivoryDim: 0xbdb5a2,
  slate: 0x5f6d79,
  slateDark: 0x3c4650,
  amber: 0xd49a2e,
  vermilion: 0xd64a2c,
  glass: 0x0f1418,
  rubber: 0x141516,
  steel: 0x8c9196,
  timber: 0x6b5a43,
};

const edgeMat = new THREE.LineBasicMaterial({ color: 0x0b0c0d, transparent: true, opacity: 0.85 });
const edgeMatLight = new THREE.LineBasicMaterial({ color: 0xf2ecdc, transparent: true, opacity: 0.35 });

export function std(color: number, rough = 0.6, metal = 0.1, extra: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
}

/** Mesh with fine silhouette edges. */
function part(geo: THREE.BufferGeometry, mat: THREE.Material, edges: 'dark' | 'light' | false = 'dark', angle = 28): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  if (edges) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, angle), edges === 'dark' ? edgeMat : edgeMatLight);
    e.raycast = () => {};
    m.add(e);
  }
  return m;
}
function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, edges: 'dark' | 'light' | false = 'dark') {
  const m = part(new THREE.BoxGeometry(w, h, d), mat, edges);
  m.position.set(x, y, z);
  return m;
}

// ------------------------------------------------------------------------------------- wheels ----
function wheel(radius: number, width: number, dual = false): THREE.Group {
  const g = new THREE.Group();
  const spin = new THREE.Group();
  spin.name = 'spin';
  g.add(spin);
  const tyreMat = std(PAL.rubber, 0.92, 0);
  const rimMat = std(dual ? PAL.ivoryDim : PAL.steel, 0.4, 0.55);
  const n = dual ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const off = dual ? (i === 0 ? -width * 0.55 : width * 0.55) : 0;
    const tyre = part(new THREE.CylinderGeometry(radius, radius, width, 28, 1), tyreMat, 'dark', 40);
    tyre.rotation.x = Math.PI / 2;
    tyre.position.z = off;
    spin.add(tyre);
    // sidewall bead and rim
    const rim = part(new THREE.CylinderGeometry(radius * 0.58, radius * 0.58, width * 1.02, 20), rimMat, 'dark', 40);
    rim.rotation.x = Math.PI / 2;
    rim.position.z = off;
    spin.add(rim);
  }
  // hub with lugs and one contrasting spoke so rotation is readable
  const hubMat = std(PAL.graphite2, 0.5, 0.4);
  const outer = (dual ? width * 1.1 : width * 0.5) + 0.012;
  for (const side of [-1, 1]) {
    const hub = part(new THREE.CylinderGeometry(radius * 0.2, radius * 0.24, 0.05, 12), hubMat, 'dark');
    hub.rotation.x = Math.PI / 2;
    hub.position.z = side * outer;
    spin.add(hub);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.03, 6), std(PAL.steel, 0.3, 0.8));
      lug.rotation.x = Math.PI / 2;
      lug.position.set(Math.cos(a) * radius * 0.36, Math.sin(a) * radius * 0.36, side * (outer + 0.01));
      spin.add(lug);
    }
    const mark = new THREE.Mesh(new THREE.BoxGeometry(radius * 0.5, 0.035, 0.01), std(PAL.amber, 0.5, 0.2));
    mark.position.set(radius * 0.44, 0, side * (outer + 0.008));
    spin.add(mark);
  }
  return g;
}

export interface VehicleRig {
  root: THREE.Group;            // positioned/rotated by the layer
  wheels: THREE.Group[];        // spin about local Z
  steer: THREE.Group[];         // front steering pivots (rotate about Y)
  wheelRadius: number;
  brakeMats: THREE.MeshStandardMaterial[];
  headMats: THREE.MeshStandardMaterial[];
  strobe?: { lamp: THREE.MeshStandardMaterial; glow: THREE.Sprite; light: THREE.PointLight; dome: THREE.Object3D };
  anchors: Record<string, THREE.Object3D>;
  length: number;
  width: number;
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  r.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let _glow: THREE.Texture | null = null;
export const glowTex = () => (_glow ??= glowTexture());

function anchor(name: string, x: number, y: number, z: number, parent: THREE.Object3D, map: Record<string, THREE.Object3D>) {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(x, y, z);
  parent.add(o);
  map[name] = o;
}

// -------------------------------------------------------------------------------------- truck ----
/** Two-axle-plus-tandem Indian high-side freight truck (10.2 m), TruckShield unit on the cab roof. */
export function buildTruck(): VehicleRig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const anchors: Record<string, THREE.Object3D> = {};
  const L = 10.2, W = 2.5;
  const front = L / 2;           // +5.1
  const cabPaint = std(0x5f6e7b, 0.5, 0.08);
  const cabTrim = std(PAL.ivory, 0.5, 0.1);
  const chassis = std(PAL.graphite, 0.7, 0.3);
  const glass = std(PAL.glass, 0.08, 0.6, { envMapIntensity: 1 });
  const bodyPanel = std(0xcfc6ae, 0.75, 0.05);
  const rib = std(0x5a5144, 0.7, 0.1);

  // chassis rails and cross members
  for (const z of [-0.45, 0.45]) body.add(box(L - 0.6, 0.22, 0.12, chassis, -0.2, 0.86, z));
  for (let x = -4.4; x <= 3.6; x += 1.6) body.add(box(0.1, 0.12, 0.9, chassis, x, 0.86, 0, false));

  // cab: boxy, slightly tapered roof, visor
  const cabLen = 2.05, cabX = front - cabLen / 2 - 0.12;
  const cabShape = new THREE.Shape();
  // side profile in (x forward, y up) relative to cab centre
  cabShape.moveTo(-cabLen / 2, 1.0);
  cabShape.lineTo(cabLen / 2, 1.0);
  cabShape.lineTo(cabLen / 2, 1.85);
  cabShape.lineTo(cabLen / 2 - 0.12, 2.95);
  cabShape.lineTo(-cabLen / 2, 3.02);
  cabShape.lineTo(-cabLen / 2, 1.0);
  const cabGeo = new THREE.ExtrudeGeometry(cabShape, { depth: W - 0.08, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 2 });
  cabGeo.translate(0, 0, -(W - 0.08) / 2);
  const cab = part(cabGeo, cabPaint, 'dark', 25);
  cab.position.x = cabX;
  body.add(cab);
  // ivory lower band and grille
  body.add(box(0.06, 0.55, W - 0.1, cabTrim, front - 0.08, 1.38, 0));
  for (let i = 0; i < 6; i++) body.add(box(0.03, 0.04, W - 0.5, std(PAL.graphite, 0.6, 0.3), front - 0.03, 1.2 + i * 0.075, 0, false));
  // windscreen (two panes) and side windows
  for (const z of [-0.6, 0.6]) {
    const ws = box(0.04, 0.82, 1.08, glass, front - 0.17, 2.38, z, 'light');
    ws.rotation.z = 0.1;
    body.add(ws);
  }
  for (const z of [-(W / 2) - 0.002, W / 2 + 0.002]) body.add(box(0.9, 0.6, 0.02, glass, cabX + 0.35, 2.4, z, 'light'));
  // door lines and handles
  for (const z of [-(W / 2) - 0.01, W / 2 + 0.01]) {
    body.add(box(0.02, 1.7, 0.01, std(PAL.graphite, 0.6), cabX - 0.62, 1.95, z, false));
    body.add(box(0.16, 0.04, 0.02, std(PAL.steel, 0.3, 0.8), cabX - 0.35, 1.92, z * 1.01, false));
  }
  // sun visor ("crown") over the windscreen, a common Indian cab feature
  const visor = box(0.42, 0.08, W + 0.02, cabTrim, front - 0.05, 3.0, 0);
  visor.rotation.z = -0.12;
  body.add(visor);
  // bumper, headlamps, indicators
  body.add(box(0.2, 0.28, W + 0.04, std(PAL.graphite2, 0.5, 0.4), front, 0.72, 0));
  const headMats: THREE.MeshStandardMaterial[] = [];
  for (const z of [-0.95, 0.95]) {
    const hm = std(0xfff4dc, 0.2, 0, { emissive: 0xffe9b8, emissiveIntensity: 0 });
    headMats.push(hm);
    const hl = part(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 20), hm, 'dark');
    hl.rotation.z = Math.PI / 2;
    hl.position.set(front + 0.02, 1.12, z);
    body.add(hl);
    body.add(box(0.04, 0.08, 0.18, std(PAL.amber, 0.4, 0, { emissive: PAL.amber, emissiveIntensity: 0.05 }), front + 0.03, 0.95, z * 1.05, false));
  }
  // mirrors on arms
  for (const s of [-1, 1]) {
    body.add(box(0.5, 0.03, 0.03, std(PAL.graphite, 0.5, 0.5), front - 0.35, 2.55, s * (W / 2 + 0.22), false));
    body.add(box(0.06, 0.42, 0.2, std(PAL.graphite2, 0.4, 0.3), front - 0.12, 2.42, s * (W / 2 + 0.42)));
  }
  // steps, fuel tank (left side) and battery box
  for (const s of [-1, 1]) body.add(box(0.5, 0.05, 0.22, std(PAL.steel, 0.4, 0.7), cabX - 0.1, 0.62, s * (W / 2 - 0.05), false));
  const tank = part(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 20), std(PAL.steel, 0.35, 0.75), 'dark');
  tank.rotation.z = Math.PI / 2;
  tank.position.set(0.9, 0.75, -0.92);
  body.add(tank);
  body.add(box(0.7, 0.45, 0.45, std(PAL.graphite2, 0.6, 0.2), 0.9, 0.78, 0.92));

  // cargo body: high side walls with ribs, open top under tarpaulin
  const bodyLen = 7.2, bodyX = front - cabLen - 0.32 - bodyLen / 2;
  body.add(box(bodyLen, 0.16, W, std(PAL.graphite2, 0.7, 0.2), bodyX, 1.18, 0));
  for (const s of [-1, 1]) {
    body.add(box(bodyLen, 1.75, 0.06, bodyPanel, bodyX, 2.13, s * (W / 2 - 0.03)));
    for (let i = 0; i <= 8; i++) body.add(box(0.07, 1.8, 0.05, rib, bodyX - bodyLen / 2 + 0.05 + (i * (bodyLen - 0.1)) / 8, 2.13, s * (W / 2 + 0.01), false));
    body.add(box(bodyLen, 0.06, 0.07, rib, bodyX, 3.02, s * (W / 2), false));
    body.add(box(bodyLen, 0.06, 0.07, rib, bodyX, 1.55, s * (W / 2 + 0.01), false));
  }
  body.add(box(0.06, 1.75, W, bodyPanel, bodyX + bodyLen / 2 - 0.03, 2.13, 0));
  const tail = box(0.07, 1.75, W - 0.04, bodyPanel, bodyX - bodyLen / 2 + 0.035, 2.13, 0);
  body.add(tail);
  for (const y of [1.6, 2.65]) body.add(box(0.04, 0.05, W - 0.1, rib, bodyX - bodyLen / 2 - 0.01, y, 0, false));
  // tarpaulin: a shallow arc across the width, axis along the body
  const tarpGeo = new THREE.CylinderGeometry(2.2, 2.2, bodyLen + 0.04, 32, 1, true, -0.6, 1.2);
  tarpGeo.rotateZ(Math.PI / 2);
  tarpGeo.rotateX(-Math.PI / 2);
  const tarpTop = part(tarpGeo, new THREE.MeshStandardMaterial({ color: 0x3a4a44, roughness: 0.9, side: THREE.DoubleSide }), 'dark', 35);
  tarpTop.position.set(bodyX, 1.2, 0);
  body.add(tarpTop);
  // lashing straps over the tarpaulin
  for (let i = 0; i < 6; i++) {
    const strapGeo = new THREE.CylinderGeometry(2.215, 2.215, 0.05, 32, 1, true, -0.6, 1.2);
    strapGeo.rotateZ(Math.PI / 2);
    strapGeo.rotateX(-Math.PI / 2);
    const strap = new THREE.Mesh(strapGeo, new THREE.MeshStandardMaterial({ color: 0xb9ad8f, roughness: 0.9, side: THREE.DoubleSide }));
    strap.position.set(bodyX - bodyLen / 2 + 0.6 + i * 1.2, 1.2, 0);
    body.add(strap);
  }

  // rear: bumper with red/white retro-reflective marking plate, tail lamps
  const rearX = bodyX - bodyLen / 2;
  body.add(box(0.12, 0.22, W - 0.2, std(PAL.graphite, 0.6, 0.4), rearX - 0.08, 0.62, 0));
  const n = 10;
  for (let i = 0; i < n; i++) {
    const col = i % 2 ? PAL.ivory : PAL.vermilion;
    body.add(box(0.02, 0.18, (W - 0.24) / n - 0.004, std(col, 0.35, 0.1, { emissive: col, emissiveIntensity: 0.04 }), rearX - 0.15, 0.62, -(W - 0.24) / 2 + ((i + 0.5) * (W - 0.24)) / n, false));
  }
  const brakeMats: THREE.MeshStandardMaterial[] = [];
  for (const z of [-0.98, 0.98]) {
    const bm = std(0x5a120a, 0.3, 0, { emissive: 0xff2a10, emissiveIntensity: 0.0 });
    brakeMats.push(bm);
    body.add(box(0.05, 0.14, 0.3, bm, rearX - 0.15, 0.88, z, 'dark'));
  }
  anchor('rear', rearX - 0.15, 1.2, 0, body, anchors);
  // mud flaps and side underrun guard
  const flap = std(0x121314, 0.9);
  for (const x of [front - 1.62 - 0.62, -4.62]) for (const s of [-1, 1]) body.add(box(0.03, 0.5, 0.5, flap, x, 0.42, s * 1.0, false));
  for (const s of [-1, 1]) for (const y of [0.55, 0.78]) body.add(box(3.3, 0.06, 0.04, std(PAL.ivoryDim, 0.5, 0.4), -0.35, y, s * (W / 2 - 0.02), false));

  // wheels: front single, rear tandem dual
  const wheels: THREE.Group[] = [];
  const steer: THREE.Group[] = [];
  const R = 0.52;
  const frontX = front - 1.55;
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(frontX, R, s * (W / 2 - 0.2));
    const w = wheel(R, 0.28);
    pivot.add(w);
    body.add(pivot);
    steer.push(pivot);
    wheels.push(w);
    for (const x of [-2.55, -3.85]) {
      const wd = wheel(R, 0.26, true);
      wd.position.set(x, R, s * (W / 2 - 0.42));
      body.add(wd);
      wheels.push(wd);
    }
  }

  // ---- TruckShield unit (roof): controller box, amber strobe dome, LoRa whip, GNSS puck, LDR ----
  const unit = new THREE.Group();
  unit.position.set(cabX - 0.1, 3.05, 0);
  body.add(unit);
  unit.add(box(0.5, 0.12, 0.7, std(PAL.graphite2, 0.5, 0.3), 0, 0.06, 0));
  const lamp = std(0x5a3c10, 0.25, 0, { emissive: 0xffa21f, emissiveIntensity: 0, transparent: true, opacity: 0.92 });
  const dome = part(new THREE.SphereGeometry(0.12, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), lamp, 'dark');
  dome.position.set(0.05, 0.12, 0);
  unit.add(dome);
  const base = part(new THREE.CylinderGeometry(0.13, 0.14, 0.05, 20), std(PAL.graphite, 0.5, 0.3), 'dark');
  base.position.set(0.05, 0.12, 0);
  unit.add(base);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xffa62a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.scale.set(2.6, 2.6, 1);
  glow.position.set(0.05, 0.2, 0);
  unit.add(glow);
  const light = new THREE.PointLight(0xffa62a, 0, 26, 1.6);
  light.position.set(0.05, 0.4, 0);
  unit.add(light);
  const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.75, 6), std(PAL.graphite, 0.4, 0.3));
  whip.position.set(-0.15, 0.5, -0.25);
  unit.add(whip);
  const puck = part(new THREE.CylinderGeometry(0.06, 0.07, 0.03, 16), std(PAL.ivory, 0.5), 'dark');
  puck.position.set(-0.15, 0.14, 0.22);
  unit.add(puck);
  const ldr = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.02, 10), std(0xb87a3a, 0.4));
  ldr.position.set(0.22, 0.13, 0.25);
  unit.add(ldr);
  anchor('strobe', 0.05, 0.25, 0, unit, anchors);
  anchor('antenna', -0.15, 0.85, -0.25, unit, anchors);
  anchor('gnss', -0.15, 0.17, 0.22, unit, anchors);
  anchor('ldr', 0.22, 0.15, 0.25, unit, anchors);
  // in-cab controller + hazard button on the dashboard
  anchor('controller', cabX + 0.55, 1.95, -0.6, body, anchors);
  anchor('button', cabX + 0.75, 2.05, -0.3, body, anchors);

  return { root, wheels, steer, wheelRadius: R, brakeMats, headMats, strobe: { lamp, glow, light, dome }, anchors, length: L, width: W };
}

// ---------------------------------------------------------------------------------------- car ----
/** Compact Indian three-box sedan (4.3 m) carrying a TruckShield receiver puck. */
export function buildCar(paint = 0xa9b1b7): VehicleRig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const anchors: Record<string, THREE.Object3D> = {};
  const L = 4.3, W = 1.74;
  const paintMat = std(paint, 0.38, 0.12);
  const glass = std(PAL.glass, 0.06, 0.7);
  const trim = std(PAL.graphite, 0.6, 0.2);
  const R = 0.31;
  // body side profile (x forward, y up); extruded across the width with rounded bevels
  const s = new THREE.Shape();
  const p: [number, number][] = [
    [-2.15, 0.42], [-2.17, 0.72], [-2.08, 0.95], [-1.45, 1.0], [-0.95, 1.42], [0.45, 1.45], [1.12, 1.0],
    [2.05, 0.88], [2.17, 0.66], [2.13, 0.38], [1.62, 0.3], [1.55, 0.42], [1.45, 0.58], [1.2, 0.64], [0.9, 0.58], [0.8, 0.3],
    [-1.0, 0.3], [-1.1, 0.5], [-1.32, 0.63], [-1.6, 0.6], [-1.75, 0.42],
  ];
  s.moveTo(p[0][0], p[0][1]);
  for (const q of p.slice(1)) s.lineTo(q[0], q[1]);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: W - 0.16, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 3, curveSegments: 4 });
  geo.translate(0, 0, -(W - 0.16) / 2);
  body.add(part(geo, paintMat, 'dark', 22));
  // greenhouse glass band
  const gs = new THREE.Shape();
  const gp: [number, number][] = [[-1.38, 1.02], [-0.93, 1.38], [0.42, 1.41], [1.04, 1.02]];
  gs.moveTo(gp[0][0], gp[0][1]);
  for (const q of gp.slice(1)) gs.lineTo(q[0], q[1]);
  gs.closePath();
  const gGeo = new THREE.ExtrudeGeometry(gs, { depth: W - 0.06, bevelEnabled: false });
  gGeo.translate(0, 0, -(W - 0.06) / 2);
  const gm = part(gGeo, glass, 'light', 20);
  body.add(gm);
  // B-pillar
  for (const z of [-(W / 2) + 0.02, W / 2 - 0.02]) body.add(box(0.08, 0.36, 0.02, trim, -0.25, 1.2, z, false));
  // lamps
  const headMats: THREE.MeshStandardMaterial[] = [];
  for (const z of [-0.62, 0.62]) {
    const hm = std(0xfff6e4, 0.15, 0, { emissive: 0xfff0d0, emissiveIntensity: 1.6 });
    headMats.push(hm);
    const hl = box(0.06, 0.12, 0.34, hm, 2.13, 0.76, z, 'dark');
    hl.rotation.y = z > 0 ? -0.25 : 0.25;
    body.add(hl);
  }
  const brakeMats: THREE.MeshStandardMaterial[] = [];
  for (const z of [-0.64, 0.64]) {
    const bm = std(0x5a120a, 0.3, 0, { emissive: 0xff2a10, emissiveIntensity: 0.35 });
    brakeMats.push(bm);
    body.add(box(0.05, 0.12, 0.32, bm, -2.16, 0.82, z, 'dark'));
  }
  body.add(box(0.05, 0.1, 0.5, std(0xe8e4d8, 0.4), -2.18, 0.55, 0, false)); // plate
  body.add(box(0.05, 0.1, 0.5, std(0xe8e4d8, 0.4), 2.18, 0.5, 0, false));
  body.add(box(0.06, 0.16, 1.1, trim, 2.14, 0.55, 0, false)); // grille
  for (const zs of [-1, 1]) body.add(box(0.18, 0.08, 0.1, trim, 0.95, 1.05, zs * (W / 2 + 0.06), false)); // mirrors
  // receiver puck on the dashboard and the paired phone
  anchor('receiver', 0.85, 1.05, -0.2, body, anchors);
  anchor('phone', 0.7, 1.08, 0.1, body, anchors);
  anchor('eye', 0.05, 1.18, -0.36, body, anchors);
  const wheels: THREE.Group[] = [];
  const steer: THREE.Group[] = [];
  for (const [x, front] of [[1.33, true], [-1.38, false]] as const) {
    for (const zs of [-1, 1]) {
      const w = wheel(R, 0.2);
      if (front) {
        const pivot = new THREE.Group();
        pivot.position.set(x, R, zs * (W / 2 - 0.12));
        pivot.add(w);
        body.add(pivot);
        steer.push(pivot);
      } else {
        w.position.set(x, R, zs * (W / 2 - 0.12));
        body.add(w);
      }
      wheels.push(w);
    }
  }
  return { root, wheels, steer, wheelRadius: R, brakeMats, headMats, anchors, length: L, width: W };
}

// ------------------------------------------------------------------- background 2D silhouettes ----
const silCache = new Map<string, THREE.BufferGeometry>();
/** Flat rounded-rectangle footprint for background traffic (deliberately simpler than the 3D leads). */
/**
 * Background traffic: deliberately simpler than the two lead models. A shaded block with ink edges
 * (height by vehicle class), tail and head lamps on the end faces. Readable from above and at road level.
 */
const BG_H: Record<string, number> = { 'two-wheeler': 1.25, car: 1.45, lcv: 2.2, bus: 3.1, truck: 3.3 };
const bgMat = new THREE.MeshLambertMaterial({ color: 0x7a848d });
const bgTop = new THREE.MeshLambertMaterial({ color: 0x939ca4 });
const bgEdge = new THREE.LineBasicMaterial({ color: 0x0c0d0f, transparent: true, opacity: 0.9 });
const tailMat = new THREE.MeshBasicMaterial({ color: 0xd64a2c, side: THREE.DoubleSide, transparent: true });
const headMat = new THREE.MeshBasicMaterial({ color: 0xf2ead6, side: THREE.DoubleSide });
export function silhouette(kind: string, L: number): THREE.Object3D {
  const W = kind === 'two-wheeler' ? 0.8 : kind === 'bus' ? 2.6 : kind === 'truck' ? 2.5 : kind === 'lcv' ? 1.9 : 1.8;
  const H = BG_H[kind] ?? 1.5;
  const key = `${kind}:${L}`;
  let geo = silCache.get(key);
  if (!geo) {
    geo = new THREE.BoxGeometry(L, H, W);
    geo.translate(0, H / 2 + 0.25, 0);
    silCache.set(key, geo);
  }
  const g = new THREE.Group();
  const body = new THREE.Mesh(geo, [bgMat, bgMat, bgTop, bgMat, bgMat, bgMat]);
  g.add(body);
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), bgEdge));
  const lampY = kind === 'car' || kind === 'two-wheeler' ? 0.85 : 0.9;
  const tl = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.8, 0.16), tailMat.clone());
  tl.rotation.y = -Math.PI / 2; tl.position.set(-L / 2 - 0.02, lampY, 0); tl.name = 'tail';
  const hl = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.7, 0.14), headMat);
  hl.rotation.y = Math.PI / 2; hl.position.set(L / 2 + 0.02, lampY, 0);
  g.add(tl, hl);
  return g;
}

// ------------------------------------------------------------------------- contact shadow, beams ----
let _shadowTex: THREE.Texture | null = null;
function shadowTex() {
  if (_shadowTex) return _shadowTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 32, 4, 64, 32, 62);
  r.addColorStop(0, 'rgba(0,0,0,0.85)');
  r.addColorStop(0.55, 'rgba(0,0,0,0.5)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.save(); g.scale(1, 0.5); g.fillRect(0, 0, 128, 128); g.restore();
  g.fillStyle = r; g.fillRect(0, 0, 128, 64);
  _shadowTex = new THREE.CanvasTexture(c);
  return _shadowTex;
}
export function contactShadow(L: number, W: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(L * 1.18, W * 1.6).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: shadowTex(), transparent: true, depthWrite: false, opacity: 0.9 }));
  m.position.y = 0.025;
  m.renderOrder = 1;
  return m;
}

let _poolTex: THREE.Texture | null = null;
function poolTex() {
  if (_poolTex) return _poolTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 256;
  const g = c.getContext('2d')!;
  // elongated pool: brightest just ahead of the car, fading with distance and toward the edges
  const img = g.createImageData(64, 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 64; x++) {
    const u = (x - 31.5) / 32, v = y / 255; // v=0 near the car
    const spread = 0.25 + 0.75 * v;
    const lat = Math.max(0, 1 - (u * u) / (spread * spread));
    const lon = Math.pow(1 - v, 1.4) * Math.min(1, v * 10);
    const a = lat * lon;
    const i = (y * 64 + x) * 4;
    img.data[i] = 255; img.data[i + 1] = 236; img.data[i + 2] = 200; img.data[i + 3] = Math.round(255 * a);
  }
  g.putImageData(img, 0, 0);
  _poolTex = new THREE.CanvasTexture(c);
  _poolTex.colorSpace = THREE.SRGBColorSpace;
  return _poolTex;
}
/** Headlight beam: a soft ground pool plus a faint volumetric cone, both additive. Length in metres. */
export function headlightBeam(length = 55, width = 14): THREE.Group {
  const g = new THREE.Group();
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(width, length).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: poolTex(), transparent: true, opacity: 0.13, blending: THREE.AdditiveBlending, depthWrite: false }));
  pool.position.set(length / 2 + 1.5, 0.04, 0);
  pool.name = 'pool';
  g.add(pool);
  const coneGeo = new THREE.ConeGeometry(width * 0.32, length * 0.7, 24, 1, true);
  coneGeo.rotateZ(Math.PI / 2);
  coneGeo.translate(length * 0.35 + 2, 0.75, 0);
  const cone = new THREE.Mesh(coneGeo, new THREE.MeshBasicMaterial({ color: 0xffeccc, transparent: true, opacity: 0.035, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  cone.name = 'cone';
  cone.visible = false; // volumetric cone reads as a halo from most angles; kept off, the ground pool carries the beam
  g.add(cone);
  return g;
}
