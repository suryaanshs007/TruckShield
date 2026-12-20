// Map + Three.js scene + SVG annotations, driven by a Feed. Used by the observer and by the director.
import { useEffect, useRef } from 'react';
import maplibregl, { type Map as MLMap } from 'maplibre-gl';
import type { Route } from '@shared/route';
import { baseStyle } from '../map/style';
import { SceneLayer } from '../three/layer';
import { poses as getPoses, type Feed } from '../lib/feed';
import { CameraDirector, type Focus, type Shot } from './camera';
import { drawOverlay } from './overlay';

export interface StageApi {
  map: MLMap;
  layer: SceneLayer;
  director: CameraDirector;
  /** capture mode: render exactly one frame and resolve when it is on screen */
  renderFrame(): Promise<void>;
  setOverlay(flags: Partial<OverlayFlags>): void;
  ready: Promise<void>;
}
export interface OverlayFlags { ruler: boolean; callouts: boolean; arcs: boolean; tags: boolean }

interface Props {
  feed: Feed;
  route: Route;
  initialShot?: Shot;
  manualClock?: boolean;   // capture: camera progress set externally, no rAF loop
  onApi?: (api: StageApi) => void;
  overlay?: Partial<OverlayFlags>;
  className?: string;
  padding?: { top: number; bottom: number; left: number; right: number };
}

export function Stage({ feed, route, initialShot, manualClock, onApi, overlay, className, padding }: Props) {
  const padRef = useRef(padding);
  padRef.current = padding;
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const flags = useRef<OverlayFlags>({ ruler: true, callouts: false, arcs: true, tags: true, ...overlay });
  const feedRef = useRef(feed);
  feedRef.current = feed;

  useEffect(() => {
    if (!box.current) return;
    const origin = route.NB.at(10800).p;
    const map = new maplibregl.Map({
      container: box.current,
      style: baseStyle(true),
      center: origin,
      zoom: 13.4,
      pitch: 50,
      bearing: route.NB.headingAt(10800) - 58,
      maxPitch: 89.5,
      maxZoom: 23.6,
      attributionControl: { compact: false },
      fadeDuration: 0,
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: !!manualClock },
      renderWorldCopies: false,
    } as any);
    map.setVerticalFieldOfView?.(40);
    const layer = new SceneLayer(route, origin);
    const director = new CameraDirector(map, route);
    if (initialShot) director.go(initialShot, 0);
    let raf = 0;
    let last = performance.now();
    let resolveFrame: (() => void) | null = null;
    let loaded = false;
    const ready = new Promise<void>((res) => map.on('load', () => {
      map.addLayer(layer);
      loaded = true;
      map.once('idle', () => res());
    }));

    const focus = (): Focus => feedRef.current.view().run?.focus ?? { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' };
    const prepare = (dt: number) => {
      const f = feedRef.current;
      const ps = getPoses(f);
      const v = f.view();
      const strobe: Record<string, number> = {};
      for (const [id, d] of Object.entries(v.devices)) strobe[id] = d.strobe;
      const shot = director.current();
      const hide = new Set<string>();
      if (shot.kind === 'driver') hide.add(shot.id ?? focus().targetId ?? '');
      layer.update({ t: f.now(), poses: ps, strobe, night: v.run?.night ?? true, hide });
      director.padding = padRef.current ?? { top: 0, bottom: 0, left: 0, right: 0 };
      if (!manualClock) director.step(dt);
      director.apply(ps, focus());
      layer.onRender = () => {
        if (svg.current) {
          const c = map.getCanvas();
          svg.current.innerHTML = drawOverlay({
            shot: shot.kind, t: f.now(), poses: ps, view: v, focus: focus(), layer, route, width: c.clientWidth, height: c.clientHeight,
            rangeM: v.run?.radio.rangeM ?? 1500, showRuler: flags.current.ruler, callouts: flags.current.callouts && shot.kind === 'truck',
            arcs: flags.current.arcs, tags: flags.current.tags && shot.kind !== 'driver',
          });
        }
        if (resolveFrame) { const r = resolveFrame; resolveFrame = null; requestAnimationFrame(() => r()); }
      };
      map.triggerRepaint();
    };
    const loop = () => {
      const now = performance.now();
      if (loaded) prepare(now - last);
      last = now;
      raf = requestAnimationFrame(loop);
    };
    if (!manualClock) raf = requestAnimationFrame(loop);

    const api: StageApi = {
      map, layer, director, ready,
      renderFrame: () => new Promise<void>((res) => { resolveFrame = res; prepare(0); }),
      setOverlay: (f) => { flags.current = { ...flags.current, ...f }; },
    };
    onApi?.(api);
    (window as any).__stage = api;
    return () => { cancelAnimationFrame(raf); map.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  useEffect(() => { flags.current = { ...flags.current, ...overlay }; }, [overlay?.ruler, overlay?.callouts, overlay?.arcs, overlay?.tags]);

  return (
    <div className={`stage ${className ?? ''}`} style={{ position: 'absolute', inset: 0 }}>
      <div ref={box} style={{ position: 'absolute', inset: 0 }} />
      <svg ref={svg} className="overlay" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
    </div>
  );
}
