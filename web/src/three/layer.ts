// MapLibre custom layer that renders the 3D scene with Three.js in the map's own GL context.
// Scene frame: X east, Y north, Z up, units = metres at the scene origin, positions derived from exact
// Web-Mercator so meshes line up with the OSM basemap everywhere in the corridor.
import * as THREE from 'three';
import maplibregl, { type CustomLayerInterface, type Map as MLMap } from 'maplibre-gl';
import type { Route } from '@shared/route';
import { buildCar, buildTruck, contactShadow, headlightBeam, silhouette, type VehicleRig } from './models';
import { buildRoadMeshes } from './road';
import { strobeIntensity } from '../lib/state';
import type { VehiclePose } from '../lib/feed';

const D = Math.PI / 180;

interface Actor {
  id: string;
  holder: THREE.Group;      // scene-frame position + heading
  rig?: VehicleRig;
  bg?: THREE.Object3D;
  shadow?: THREE.Mesh;
  beam?: THREE.Group;
  spot?: THREE.SpotLight;
  seen: number;
  kind: string;
}

export interface FrameInput {
  t: number;                         // scenario ms
  poses: VehiclePose[];
  strobe: Record<string, number>;    // device id -> strobe mode (from io/<id>)
  night: boolean;
  hide?: Set<string>;                // e.g. ego car in driver view
  highlight?: string;
}

export class SceneLayer implements CustomLayerInterface {
  readonly id = 'ts-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  map!: MLMap;
  renderer!: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.Camera();
  private originMerc: maplibregl.MercatorCoordinate;
  private s0: number;
  private actors = new Map<string, Actor>();
  private frame?: FrameInput;
  private hemi = new THREE.HemisphereLight(0x9aa8b4, 0x14161a, 1.1);
  private moon = new THREE.DirectionalLight(0xc0cad4, 0.7);
  lastMVP = new THREE.Matrix4();
  private roadsBuilt = false;
  onRender?: () => void;

  constructor(readonly route: Route, readonly origin: [number, number]) {
    this.originMerc = maplibregl.MercatorCoordinate.fromLngLat(origin, 0);
    this.s0 = this.originMerc.meterInMercatorCoordinateUnits();
    this.hemi.position.set(0, 0, 1);
    this.moon.position.set(-0.4, 0.6, 1);
    this.scene.add(this.hemi, this.moon);
  }

  /** lon/lat -> scene units (metres at origin, exact mercator). */
  toScene(lon: number, lat: number): [number, number] {
    const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(m.x - this.originMerc.x) / this.s0, -(m.y - this.originMerc.y) / this.s0];
  }

  onAdd(map: MLMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    if (!this.roadsBuilt) this.buildRoads();
  }

  // ----------------------------------------------------------------------------------- roads ----
  private buildRoads() {
    this.roadsBuilt = true;
    for (const m of buildRoadMeshes(this.route, (lon, lat) => this.toScene(lon, lat))) this.scene.add(m);
  }

  // ---------------------------------------------------------------------------------- actors ----
  private actor(p: VehiclePose): Actor {
    let a = this.actors.get(p.id);
    if (a) return a;
    const holder = new THREE.Group();
    a = { id: p.id, holder, seen: 0, kind: p.k };
    if (p.bg) {
      a.bg = silhouette(p.k, p.L);
      const wrap = new THREE.Group();
      wrap.rotation.x = Math.PI / 2;
      wrap.add(a.bg);
      holder.add(wrap);
    } else {
      const rig = p.k === 'truck' ? buildTruck() : buildCar(p.id === 'CAR-B' ? 0xb7bcbf : p.id === 'CAR-A' ? 0x7d8c9a : 0x8f8a80);
      a.rig = rig;
      const wrap = new THREE.Group();
      wrap.rotation.x = Math.PI / 2;
      wrap.add(rig.root);
      a.shadow = contactShadow(rig.length, rig.width);
      rig.root.add(a.shadow);
      if (p.k !== 'truck') {
        a.beam = headlightBeam();
        rig.root.add(a.beam);
        const spot = new THREE.SpotLight(0xfff0d8, 9, 110, 0.3, 0.85, 0.55);
        spot.position.set(2.1, 0.75, 0);
        spot.target.position.set(45, -0.8, 0);
        rig.root.add(spot, spot.target);
        a.spot = spot;
      }
      holder.add(wrap);
    }
    this.scene.add(holder);
    this.actors.set(p.id, a);
    return a;
  }

  update(f: FrameInput) { this.frame = f; }

  private applyFrame() {
    const f = this.frame;
    if (!f) return;
    const stamp = f.t;
    for (const p of f.poses) {
      const a = this.actor(p);
      a.seen = stamp;
      const [x, y] = this.toScene(p.lon, p.lat);
      a.holder.position.set(x, y, 0);
      a.holder.rotation.z = (90 - p.h) * D;
      const hidden = !!f.hide?.has(p.id);
      a.holder.visible = true;
      if (a.rig) { a.rig.root.children[0].visible = !hidden; if (a.shadow) a.shadow.visible = !hidden; }
      else a.holder.visible = !hidden;
      if (a.rig) {
        const r = a.rig;
        if (p.w !== undefined) for (const w of r.wheels) (w.getObjectByName('spin') as THREE.Object3D).rotation.z = -p.w;
        const steer = Math.max(-0.5, Math.min(0.5, (p.s ?? 0) * 18));
        for (const s of r.steer) s.rotation.y = -steer;
        const braking = p.b && (p.a ?? 0) < -0.3 && p.v > 0.5;
        for (const m of r.brakeMats) m.emissiveIntensity = braking ? 3.2 : p.k === 'truck' ? 0 : f.night ? 0.45 : 0;
        const lightsOn = f.night && p.k !== 'truck';
        for (const m of r.headMats) m.emissiveIntensity = lightsOn ? 2.2 : 0;
        if (a.beam) { a.beam.visible = lightsOn; }
        if (a.spot) a.spot.intensity = lightsOn ? 9 : 0;
        if (r.strobe) {
          const mode = f.strobe[p.id] ?? 0;
          const k = strobeIntensity(mode, f.t);
          r.strobe.lamp.emissiveIntensity = 0.15 + k * 9;
          (r.strobe.glow.material as THREE.SpriteMaterial).opacity = k * 0.95;
          r.strobe.glow.scale.setScalar(2.2 + k * 2.4);
          r.strobe.light.intensity = k * (f.night ? 260 : 60);
        }
      }
      if (a.bg) {
        const tail = a.bg.getObjectByName('tail') as THREE.Mesh | undefined;
        if (tail) (tail.material as THREE.MeshBasicMaterial).opacity = p.b ? 1 : 0.55;
      }
    }
    for (const [id, a] of this.actors) {
      if (a.seen !== stamp) { this.scene.remove(a.holder); this.actors.delete(id); }
    }
  }

  /** World position of a named anchor on a vehicle rig (scene units), for hardware callouts. */
  anchorWorld(vehicleId: string, name: string): THREE.Vector3 | null {
    const a = this.actors.get(vehicleId);
    const o = a?.rig?.anchors[name];
    if (!o) return null;
    a!.holder.updateMatrixWorld(true);
    return o.getWorldPosition(new THREE.Vector3());
  }

  /** Project a scene-frame point to CSS pixels using the last rendered matrix. */
  project(v: THREE.Vector3): { x: number; y: number; visible: boolean } {
    const p = v.clone().applyMatrix4(this.lastMVP);
    const c = this.map.getCanvas();
    return { x: (p.x * 0.5 + 0.5) * c.clientWidth, y: (-p.y * 0.5 + 0.5) * c.clientHeight, visible: p.z > -1 && p.z < 1 };
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: any) {
    this.applyFrame();
    const mvp = new THREE.Matrix4().fromArray(args.defaultProjectionData?.mainMatrix ?? args.modelViewProjectionMatrix);
    const m = new THREE.Matrix4().makeTranslation(this.originMerc.x, this.originMerc.y, 0).scale(new THREE.Vector3(this.s0, -this.s0, this.s0));
    this.camera.projectionMatrix = mvp.multiply(m);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.lastMVP.copy(this.camera.projectionMatrix);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    this.onRender?.();
  }
}
