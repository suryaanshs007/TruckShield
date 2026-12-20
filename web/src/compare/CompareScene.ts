// Matched comparison: two identical 3D scenes on the same real NH48 stretch, rendered side by side
// with one renderer and one clock. Only the driver's knowledge differs. Motion comes from
// shared/physics.ts (the same formulas the docs and tests use).
import * as THREE from 'three';
import type { Route } from '@shared/route';
import { windowedTrajectory, type Assumptions, type TrajSample } from '@shared/physics';
import { buildCar, buildTruck, contactShadow, headlightBeam, type VehicleRig } from '../three/models';
import { buildRoadMeshes } from '../three/road';
import { strobeIntensity } from '../lib/state';

export const STOP_CH = 10800;
export const TRUCK_LATERAL = -3.3;   // ASSUMPTION for the crash comparison: truck intrudes 1.45 m into lane 1
export const CAR_LATERAL = -1.75;    // car travelling in lane 1
export const START_GAP = 200;        // zoomed final 200 m approach, synced at the 200 m gate (fits 20 s clip with zero offset)

export interface Side {
  label: string;
  v0: number;                // initial upstream speed (m/s)
  entrySpeedMs: number;      // speed entering the 200 m gate (m/s)
  tGate: number;             // elapsed seconds from upstream reference to 200 m gate
  warned: boolean;
  traj: (t: number) => TrajSample;
  contactT: number | null;   // s from 200 m gate, null = stops short
  contactV: number;          // m/s at contact
  stopX: number;             // final x (m from 200 m gate) if no contact
  stopT: number | null;      // s from 200 m gate when stopped, null if impact
}

export function makeSide(label: string, v0: number, receiptM: number, warned: boolean, a: Assumptions): Side {
  const { sample, tGate, entrySpeedMs } = windowedTrajectory(v0, receiptM, START_GAP, a, warned);
  let contactT: number | null = null, contactV = 0, stopX = 0, stopT: number | null = null;
  for (let t = 0; t < 60; t += 0.001) {
    const s = sample(t);
    if (s.x >= START_GAP) { contactT = t; contactV = s.v; break; }
    stopX = s.x;
    if (s.v <= 0 && t > 0.1) { stopT = t; break; }
  }
  return { label, v0, entrySpeedMs, tGate, warned, traj: sample, contactT, contactV, stopX, stopT };
}

interface World { scene: THREE.Scene; car: VehicleRig; carHolder: THREE.Group; truck: VehicleRig; cam: THREE.PerspectiveCamera; flash: THREE.Mesh }

export class CompareScene {
  renderer: THREE.WebGLRenderer;
  worlds: World[] = [];
  private origin: [number, number];
  private kx: number;
  constructor(readonly canvas: HTMLCanvasElement, readonly route: Route, readonly sides: Side[]) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.45;
    this.renderer.setScissorTest(true);
    this.origin = route.NB.at(STOP_CH).p as [number, number];
    this.kx = 111320 * Math.cos((this.origin[1] * Math.PI) / 180);
    for (const s of sides) this.worlds.push(this.buildWorld(s));
  }
  private toXY = (lon: number, lat: number): [number, number] => [(lon - this.origin[0]) * this.kx, (lat - this.origin[1]) * 110540];

  private place(o: THREE.Object3D, ch: number, lateral: number) {
    const a = this.route.NB.at(ch, lateral);
    const [x, y] = this.toXY(a.p[0], a.p[1]);
    o.position.set(x, y, 0);
    o.rotation.set(0, 0, ((90 - a.heading) * Math.PI) / 180);
  }

  private buildWorld(side: Side): World {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d0f11);
    scene.fog = new THREE.Fog(0x0d0f11, 60, 420);
    const hemi = new THREE.HemisphereLight(0x8b98a5, 0x121417, 0.9);
    hemi.position.set(0, 0, 1);
    scene.add(hemi);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0x151719, roughness: 1 }));
    ground.position.z = -0.01;
    scene.add(ground);
    for (const m of buildRoadMeshes(this.route, this.toXY, { NB: [STOP_CH - 900, STOP_CH + 600], SB: [this.route.SB.length - STOP_CH - 700, this.route.SB.length - STOP_CH + 900] })) scene.add(m);
    // truck (unlit) partly in lane 1
    const truck = buildTruck();
    const th = new THREE.Group();
    const tw = new THREE.Group(); tw.rotation.x = Math.PI / 2; tw.add(truck.root); th.add(tw);
    truck.root.add(contactShadow(truck.length, truck.width));
    this.place(th, STOP_CH, TRUCK_LATERAL);
    scene.add(th);
    for (const m of truck.headMats) m.emissiveIntensity = 0;
    for (const m of truck.brakeMats) m.emissiveIntensity = 0;
    // impact flash marker at the truck's rear
    const flash = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.15, 40), new THREE.MeshBasicMaterial({ color: 0xd64a2c, transparent: true, opacity: 0, side: THREE.DoubleSide, depthTest: false }));
    flash.rotation.y = Math.PI / 2;
    flash.position.set(-truck.length / 2 - 0.3, 1.1, 0);
    truck.root.add(flash);
    // car with headlights
    const car = buildCar(0xb7bcbf);
    const ch = new THREE.Group();
    const cw = new THREE.Group(); cw.rotation.x = Math.PI / 2; cw.add(car.root); ch.add(cw);
    car.root.add(contactShadow(car.length, car.width));
    car.root.add(headlightBeam());
    const spot = new THREE.SpotLight(0xfff0d8, 9, 110, 0.3, 0.85, 0.55);
    spot.position.set(2.1, 0.75, 0);
    spot.target.position.set(45, -0.8, 0);
    car.root.add(spot, spot.target);
    scene.add(ch);
    if (!side.warned && truck.strobe) { truck.strobe.light.intensity = 0; }
    const cam = new THREE.PerspectiveCamera(42, 1, 0.1, 2000);
    cam.up.set(0, 0, 1);
    return { scene, car, carHolder: ch, truck, cam, flash };
  }

  /** Render clip time t (seconds) for every side. */
  render(t: number) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(W * this.renderer.getPixelRatio())) this.renderer.setSize(W, H, false);
    const truckRearCh = STOP_CH - 5.1;
    this.worlds.forEach((w, i) => {
      const side = this.sides[i];
      const st = side.traj(Math.min(t, side.contactT ?? 1e9));
      const x = Math.min(st.x, START_GAP);
      const carCh = truckRearCh - (START_GAP - x) - 2.15;
      this.place(w.carHolder, carCh, CAR_LATERAL);
      const hit = side.contactT !== null && t >= side.contactT;
      for (const wh of w.car.wheels) (wh.getObjectByName('spin') as THREE.Object3D).rotation.z = -(x / w.car.wheelRadius);
      for (const m of w.car.brakeMats) m.emissiveIntensity = st.braking && !hit && st.v > 0.1 ? 3.2 : 0.45;
      // strobe only on the equipped (warned) side; not credited in the physics
      if (w.truck.strobe) {
        const k = side.warned ? strobeIntensity(3, t * 1000) : 0;
        w.truck.strobe.lamp.emissiveIntensity = 0.15 + k * 9;
        (w.truck.strobe.glow.material as THREE.SpriteMaterial).opacity = k * 0.95;
        w.truck.strobe.light.intensity = k * 260;
      }
      (w.flash.material as THREE.MeshBasicMaterial).opacity = hit ? Math.max(0, 1 - (t - side.contactT!) / 2.5) : 0;
      // camera: same offset from each car (behind, above, toward the median), looking down the road
      const camCh = carCh - 13;
      const ca = this.route.NB.at(camCh, CAR_LATERAL + 2.6);
      const la = this.route.NB.at(carCh + 26, CAR_LATERAL - 0.6);
      const [cx, cy] = this.toXY(ca.p[0], ca.p[1]);
      const [lx, ly] = this.toXY(la.p[0], la.p[1]);
      w.cam.position.set(cx, cy, 4.3);
      w.cam.lookAt(lx, ly, 1.0);
      w.cam.aspect = W / this.sides.length / H;
      w.cam.updateProjectionMatrix();
      const x0 = Math.round((W / this.sides.length) * i), wW = Math.round(W / this.sides.length) - (i < this.sides.length - 1 ? 2 : 0);
      this.renderer.setViewport(x0, 0, wW, H);
      this.renderer.setScissor(x0, 0, wW, H);
      this.renderer.render(w.scene, w.cam);
    });
  }

  /** distance from car front to truck rear and speed, for overlays */
  state(i: number, t: number) {
    const side = this.sides[i];
    const st = side.traj(Math.min(t, side.contactT ?? 1e9));
    const x = Math.min(st.x, START_GAP);
    const hit = side.contactT !== null && t >= side.contactT;
    return { gap: START_GAP - x, v: hit ? 0 : st.v, braking: st.braking, hit, reacting: st.reacting, phase: st.phase, totalT: st.totalT };
  }
}
